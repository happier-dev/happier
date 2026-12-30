import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { MACHINE_SERVICE_CONTROL_ACTION_ID } from '@happier-dev/protocol/local/services/actionIdsV1';
import { createDeploymentSourceMaterializationPort } from '@/deployments/targets/ownServer/exactCommitRelease';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createScmBackendRegistry } from '@/scm/registry';
import { createMachineServiceControlAction } from '@/session/actions/cliActionDeps/machineServiceControl';
import { readTcpHealthCheckV1 } from './finiteNetworkHealthCheck';
import { describe, expect, it, vi } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { DeploymentDomainCertificateRenewalObservationV1Schema,
    type DeploymentDomainCertificateRenewalObservationV1 } from '@happier-dev/protocol/deployments/deploymentDomainCertificateRenewalV1';
import { AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { readCertificateHealthCheckV1, readHttpHealthCheckV1, type AdmittedHttpHealthCheckV1 } from './finiteHttpHealthCheck';
import { HealthCheckResultV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { plugin } from '../../../../../packages/plugins/machine-services/src/manifest';
import { healthResultCheckpointKey, healthResultProjectionPageSchema, healthResultProjectionSchema, healthResultProjectionAt, readHealthResultProjectionsForSources, readSavedEnvironmentHealthResults, retainHealthResult } from '../../../../../packages/plugins/machine-services/src/healthResultProjection';
import { createHealthCheckSourceAdapter, runHealthCheckObserver } from '../../../../../packages/plugins/machine-services/src/healthObserver';
import { healthTransitionCursorStoredSchema } from '../../../../../packages/plugins/machine-services/src/healthSavedTransitions';
import { runCheckpointedPluginEventObserverV1, type BackgroundServiceContext,
    type PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { AutomationEventAdmitInputV1Schema, AutomationEventSourceDefinitionV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import type { AccountKvEntry, AccountKvService } from '@happier-dev/plugin-sdk/storage';
import type { HealthCheckResultV1, HealthCheckSourceConfigV1, JsonValue } from '@happier-dev/plugin-sdk';
import { readHeartbeatHealthCheckV1 } from './finiteHeartbeatHealthCheck';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { createConfiguredHealthCheckNotices } from '../deploymentServiceHealthNotices';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { normalizePluginAccountStorageJsonValueV1 } from '@happier-dev/protocol/plugins/data/accountKvValueV1';
import { PLUGIN_ACCOUNT_STORAGE_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { createAccountWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerAccountHost';
import { AutomationDefinitionDetailSchema, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';

import { PluginAccountStorageMutationRequestV1Schema } from '@happier-dev/protocol';
import { createAccountPluginDataStorageHost } from '@/plugins/runtime/context/accountPluginDataStorage';
import { PluginAccountStorageRowV1Schema } from '@happier-dev/protocol/plugins/data/accountKvV1';

import { createHealthCheckSourceInstanceIdV1, type PluginServices } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1, DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1, DatabaseCaptureEndpointsListResultV1Schema,
    TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1, TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 } from '@happier-dev/database-protocol';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { HealthCheckSourceConfigV1Schema } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HEALTH_CHECK_EVENT_REFS_V1, HEALTH_CHECK_SETUP_ACTION_REF_V1, SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { DATABASE_CAPTURE_PLUGIN } from '../../../../../packages/plugins/telemetry/src/index';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite';
import { captureMigrations } from '../../../../../packages/plugins/telemetry/src/store/capture';
import { localCaptureBackground } from '../../../../../packages/plugins/telemetry/src/background';
import { activate as activateAccount } from '../../../../../packages/plugins/machine-services/src/accountRuntime';
import { HEALTH_RESULTS_ACTION_ID } from '../../../../../packages/plugins/machine-services/src/actionIds';
import { runSavedHealthCheck } from '../../../../../packages/plugins/machine-services/src/savedHealthCheckRun';

const materialization = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
const source: HealthCheckSourceConfigV1 = { v: 1, subject: { kind: 'machineService', machineId: 'subject', serviceId: 'service' },
    checks: [{ checkId: 'http', kind: { pluginId: materialization.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
        config: { endpoint: 'https://example.test/private-path', expectStatus: 200 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 2 }] };
const definition: PluginCheckpointedEventSourceDefinitionV1 = {
    automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'health-trigger', triggerRevision: 1,
    sourceSelectorId: '22222222-2222-4222-8222-222222222222', eventRef: { pluginId: materialization.pluginId, localId: 'health-status' },
    sourceInstanceId: 'health:service', sourceContractVersion: 1, sourceConfig: source,
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization }, filter: null, maximumObservationAgeMs: null,
};
const result = (status: HealthCheckResultV1['status'], observedAt: number): HealthCheckResultV1 => ({ status, observedAt,
    evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'http' }, author: { kind: 'process' }, text: '{"reason":"http_status"}' }] } });

function fixture(healthSource: HealthCheckSourceConfigV1 = source, events = ['health-status'], triggerRevision = definition.triggerRevision,
    enrolledDefinition?: PluginCheckpointedEventSourceDefinitionV1) {
    let configuredSource = healthSource;
    let linkedTrigger: PluginCheckpointedEventSourceDefinitionV1 | undefined;
    let now = 1000;
    let status: HealthCheckResultV1['status'] = 'down';
    let safe = true;
    let refuseNextAdmission = false;
    let catalogRefusal: PluginError | undefined;
    let failNextCheckpoint = false;
    let active = true;
    let watcher = materialization;
    let revision = 1;
    const rows = new Map<string, AccountKvEntry>();
    const writes: JsonValue[] = [];
    const admissions: ReturnType<typeof AutomationEventAdmitInputV1Schema.parse>[] = [];
    const hostListeners = new Map<string, Set<(event: { payload: JsonValue }) => void | Promise<void>>>();
    const pluginListeners = new Map<string, Set<(event: { payload: JsonValue }) => void | Promise<void>>>();
    const sourceReports = new Set<() => void>();
    const kv = {
        async get(key: string) { return rows.get(key) ?? null; },
        async list() { return { items: [...rows].map(([key, entry]) => ({ key, ...entry })) }; },
        async set(key: string, value: JsonValue, options: { expectedVersion: number | 'absent' }) {
            normalizePluginAccountStorageJsonValueV1(value);
            if (failNextCheckpoint && key === healthResultCheckpointKey(definition.sourceInstanceId)) {
                failNextCheckpoint = false;
                throw new PluginError({ code: 'plugin_account_storage_unavailable', retryable: true });
            }
            const previous = rows.get(key);
            if ((previous?.version ?? 'absent') !== options.expectedVersion) {
                throw new PluginError({ code: 'plugin_account_kv_conflict', retryable: false });
            }
            const version = (previous?.version ?? 0) + 1;
            rows.set(key, { version, value }); writes.push(value); return { version };
        },
        async transaction<T>(operation: (store: AccountKvService) => Promise<T>) { return operation(kv as AccountKvService); },
    };
    const read = vi.fn(async (_input: { sourceInstanceId: string; checkIds: readonly string[] }): Promise<readonly { checkId: string; result: HealthCheckResultV1 }[]> => [{ checkId: 'http', result: result(status, now) }]);
    const execute = vi.fn(async (id: string, input: unknown) => {
        if (id === 'automation.event.sources.list' && catalogRefusal) throw catalogRefusal;
        if (id === 'automation.event.sources.list') return { kind: 'page', revision: String(revision),
            definitions: !active ? [] : [
                ...(enrolledDefinition ? [enrolledDefinition] : events.map((localId, index) => ({
                    ...definition, triggerId: `health-trigger-${index}`, triggerRevision,
                    eventRef: { ...definition.eventRef, localId }, sourceConfig: configuredSource,
                    observationTransport: { kind: 'checkpointedPull' as const, watcherMaterializationRef: watcher },
                }))),
                ...(linkedTrigger ? [linkedTrigger] : []),
            ], nextCursor: null };
        if (id === 'automation.event.source.status.report') {
            if (input && typeof input === 'object' && 'kind' in input && input.kind === 'source') {
                for (const listener of sourceReports) listener();
            }
            return { kind: 'reported' };
        }
        if (id === 'automation.event.admit') {
            const request = AutomationEventAdmitInputV1Schema.parse(input); admissions.push(request);
            if (refuseNextAdmission) {
                refuseNextAdmission = false;
                return { results: request.definitions.map(() => ({ kind: 'blocked', reason: 'temporarilyUnavailable', checkpointSafe: false })) };
            }
            return { results: safe ? request.definitions.map(() => ({ kind: 'admitted', checkpointSafe: true, runId: 'run-1' })) : [] };
        }
        throw new Error(`Unexpected host Action ${id}`);
    });
    // SDK host Actions, Account KV and finite health reads are genuine plugin
    // boundaries; the source adapter and SDK admission/runner remain real.
    const context = { plugin: { id: materialization.pluginId, version: '0.0.0' },
        contribution: { id: 'health-observer', qualifiedId: `${materialization.pluginId}/backgroundServices/health-observer` },
        surface: 'background', invokedAtMs: now, materialization, signal: new AbortController().signal,
        services: { actions: { execute }, healthChecks: { read }, storage: { account: { kv: kv as AccountKvService } },
            events: { host: { subscribe: (target: { eventId: string }, listener: (event: { payload: JsonValue }) => void | Promise<void>) => {
                let listeners = hostListeners.get(target.eventId);
                if (!listeners) { listeners = new Set(); hostListeners.set(target.eventId, listeners); }
                listeners.add(listener);
                return { dispose() { listeners.delete(listener); } };
            } }, plugin: { subscribe(target: { localId: string }, listener: (event: { payload: JsonValue }) => void | Promise<void>) {
                let listeners = pluginListeners.get(target.localId);
                if (!listeners) { listeners = new Set(); pluginListeners.set(target.localId, listeners); }
                listeners.add(listener);
                return { dispose() { listeners.delete(listener); } };
            } } } },
    } as unknown as BackgroundServiceContext;
    const adapter = createHealthCheckSourceAdapter(() => now, context.services.events.host, context.services.events.plugin);
    const errors: unknown[] = [];
    const cycle = (sourceAdapter = adapter, selectedContext = context) => runCheckpointedPluginEventObserverV1({
        context: selectedContext, source: { ...sourceAdapter, async observe(input) {
            try { return await sourceAdapter.observe(input); } catch (error) { errors.push(error); throw error; }
        } }, mode: 'once', now: () => now,
    });
    // A fixture-driven wake subscription spans several finite cycles. The
    // finite runner must leave that subscription under the caller's custody.
    const cycleWithExternalWake = () => cycle({ ...adapter, subscribeWake: undefined });
    return { context, adapter, errors, read, execute, writes, rows, admissions, cycle, cycleWithExternalWake, kv, tick(value: HealthCheckResultV1['status']) { now += 1000; status = value; },
        clock(time: number) { now = time; },
        async heartbeat(payload: JsonValue) {
            for (const listener of hostListeners.get('@happier/health-check/heartbeat-received') ?? []) await listener({ payload });
        },
        async monitor(payload: JsonValue, localId = 'health-uptime-kuma-observed') {
            for (const listener of pluginListeners.get(localId) ?? []) await listener({ payload });
        },
        async invalidate(payload: JsonValue) {
            for (const listener of hostListeners.get('@happier/automation/event-sources-invalidated') ?? []) await listener({ payload });
        },
        async accountChange(payload: JsonValue) {
            for (const listener of hostListeners.get('@happier/account/entities-invalidated') ?? []) await listener({ payload });
        },
        onSourceReport(listener: () => void) { sourceReports.add(listener); },
        configure(next: HealthCheckSourceConfigV1) { configuredSource = next; revision += 1; },
        arm(trigger: PluginCheckpointedEventSourceDefinitionV1) { linkedTrigger = trigger; revision += 1; },
        failCheckpointOnce() { failNextCheckpoint = true; },
        refuseOnce() { refuseNextAdmission = true; },
        refuseCatalog(error: PluginError) { catalogRefusal = error; },
        safe(value: boolean) { safe = value; }, remove() { active = false; revision += 1; },
        assign(machineId: string) { watcher = { ...materialization, machineId }; revision += 1; },
        // A continuous runner retains its owner across adoption cycles. The
        // once-mode driver below deliberately supplies that retirement boundary.
        async retire() { await adapter.retire?.({ context, definitions: active ? [{ ...definition,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: watcher } }] : [],
            revision: String(revision), isCurrent: async () => true }); }, now: () => now };
}

async function withSharedHealthCheck(layout: string, run: (input: {
    installed: ReturnType<typeof fixture>;
    requester: ReturnType<typeof fixture>;
    sourceInstanceId: string;
    check: HealthCheckSourceConfigV1['checks'][number];
    checkNow(): ReturnType<typeof runSavedHealthCheck>;
    observe(): Promise<unknown>;
    wakeInstalled(): Promise<void>;
}) => Promise<void>) {
    const { subject } = source;
    const check = { ...source.checks[0]!, periodMs: 300_000 };
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
    const configured = { ...source, checks: [check] };
    const enrolled = { ...definition, sourceConfig: configured, sourceInstanceId };
    const installed = fixture(configured, undefined, undefined, { ...enrolled,
        sourceInstanceId: layout === 'requester-only' ? definition.sourceInstanceId : sourceInstanceId });
    const requester = layout === 'unknown-own-account' ? installed : fixture(configured, undefined, undefined, enrolled);
    const lifetime = new AbortController();
    const chosenMachine = { machineId: materialization.machineId, installationId: 'fixture-installation' };
    const requesterAccount = { accountId: layout === 'unknown-own-account' ? 'installed-account' : `requester-${layout}` };
    const requesterContext = { chosenMachine, requesterAccount, signal: lifetime.signal };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: { activate: plugin.activate, activateAccount },
        services: requester.context.services });
    const started = new Promise<void>(resolve => installed.onSourceReport(resolve));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1000);
    const installedObserver = runHealthCheckObserver({ ...installed.context, signal: lifetime.signal,
        ...(layout.startsWith('unknown-') ? {} : { requesterAccount: { accountId: 'installed-account' } }) });
    try {
        await Promise.race([started, installedObserver]);
        await run({ installed, requester, check, sourceInstanceId,
            checkNow: () => runSavedHealthCheck({ subject, check, signal: lifetime.signal },
                (action, input, { signal }) => kit.invokeAction(action.localId, input, {
                    ...requesterContext, surface: 'plugin', agentCaller: true, sessionId: 'requester-session', signal,
                })),
            observe: () => kit.invokeAction(SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1.localId, {}, { ...requesterContext, surface: 'cli' }),
            wakeInstalled: () => installed.invalidate({ reason: 'reconnect', pluginIds: [materialization.pluginId] }),
        });
    } finally {
        lifetime.abort();
        await installedObserver;
        await kit.dispose();
        vi.useRealTimers();
    }
}

describe('saved health source registration and finite cycles', () => {
    it('keeps the bound Environment Check history through machines.services.control Stop', async () => {
        const mounted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const listener = createServer(socket => socket.end());
        const closeListener = () => new Promise<void>((resolve, reject) => {
            listener.close(error => error ? reject(error) : resolve());
        });
        try {
            await new Promise<void>((resolve, reject) => {
                listener.once('error', reject);
                listener.listen(0, '127.0.0.1', resolve);
            });
            const address = listener.address();
            if (!address || typeof address === 'string') throw new Error('Expected the deployed TCP endpoint');

            const target = { serverId: 'home', machineId: materialization.machineId };
            const observer = { machineId: target.machineId, installationId: 'installation' };
            const subject = { kind: 'environment' as const, environmentId: 'checkout' };
            const document = 'services:\n  web:\n    image: example/web\n';
            const materializer = createDeploymentSourceMaterializationPort({
                registry: createScmBackendRegistry([]),
                async admit({ deploymentId }) {
                    return { ...observer, environmentId: subject.environmentId, environmentInstanceId: subject.environmentId, deploymentId,
                        deploymentRoot: join(mounted.happyHomeDir, 'deployments'), artifactDirectory: join(mounted.happyHomeDir, 'artifacts'),
                        definition: { kind: 'stored', contentRevision: 1, document,
                            composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, profiles: [], services: ['web'] },
                        async assertCurrent() {} };
                },
            });
            const release = await materializer.materialize({ environmentId: subject.environmentId, deploymentId: 'checkout-release' });
            await release.commit();
            const owner = mounted.registry.projectManagedServices;
            // The native adapter owns the test workload's listener. The service
            // Stop and the actual TCP Check observe the same effect.
            const web = await owner.superviseProject({ kind: 'environment', ...target,
                environmentId: release.environmentId, environmentInstanceId: release.environmentInstanceId,
                deploymentId: release.deploymentId, release, composeService: 'web', serviceId: 'checkout/web',
                specIdentity: 'web', isCurrent: () => true, releaseObservation: async () => {}, nativeEffects: { keys: [] },
                processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: {
                    async inspect() {
                        return { phase: listener.listening ? 'running' : 'stopped',
                            readiness: listener.listening ? 'ready' : 'not_ready', endpoint: null };
                    },
                    async stop() { await closeListener(); return { status: 'stopped' }; },
                } } },
            });
            const check = { checkId: 'checkout-tcp', kind: { pluginId: materialization.pluginId, localId: 'tcp' },
                binding: { kind: 'healthCheck' as const }, config: { host: address.address, port: address.port },
                periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 };
            const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject, checks: [check] };
            const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
            const enrolled = { ...definition, sourceInstanceId, sourceConfig };
            const observerFixture = fixture(sourceConfig, undefined, undefined, enrolled);
            observerFixture.read.mockImplementation(async ({ sourceInstanceId: requested, checkIds }) => {
                expect(requested).toBe(sourceInstanceId);
                expect(checkIds).toEqual([check.checkId]);
                const result = await readTcpHealthCheckV1({ ...check.config, observer, vantage: 'sameMachine' }, {
                    signal: observerFixture.context.signal, now: observerFixture.now,
                });
                return [{ checkId: check.checkId, result }];
            });
            const readHistory = async () => {
                const results = await readHealthResultProjectionsForSources(observerFixture.kv, [sourceInstanceId],
                    observerFixture.context.signal);
                return results.get(sourceInstanceId);
            };
            const observe = async (time: number) => {
                observerFixture.clock(time);
                await observerFixture.cycle();
                expect(observerFixture.errors).toEqual([]);
            };

            const startedAt = Date.now() - check.periodMs;
            await observe(startedAt);
            expect(await readHistory()).toMatchObject({
                source: { sourceInstanceId, subject },
                projection: { checks: [{ checkId: check.checkId, result: { status: 'up', observedAt: startedAt } }] },
            });
            const scope = { kind: 'environment' as const, environmentId: subject.environmentId };
            const executor = createActionExecutor({
                machineServiceScope: async () => scope,
                machineServiceControl: createMachineServiceControlAction({
                    directMachineId: target.machineId, serverId: target.serverId,
                    callMachineAction: async () => { throw new Error('Native Stop must stay on the admitted Machine'); },
                    admit: async () => null, assertCurrent: async () => {},
                    canControlEnvironment: async (_serverId, environmentId) => {
                        expect(environmentId).toBe(subject.environmentId);
                        return true;
                    },
                }),
            });
            const stopped = await executor.execute(MACHINE_SERVICE_CONTROL_ACTION_ID, {
                ...target, serviceId: web.serviceId, expectedGeneration: web.instanceId, operation: 'stop',
            }, { surface: 'ui', authority: 'present_user', serverId: target.serverId,
                operationAcceptance: { actionId: MACHINE_SERVICE_CONTROL_ACTION_ID, operationId: 'checkout-stop', accept() {} },
            });
            expect(stopped).toMatchObject({ ok: true, result: { kind: 'observed', state: 'stopped', serviceId: web.serviceId } });
            expect(owner.machineServiceRows.read(web)).toMatchObject({ state: 'stopped', health: { expectedDown: 'stop' } });

            expect(await readHistory(), 'Stop preserves the bound Check checkpoint').toMatchObject({
                source: { sourceInstanceId, subject },
                projection: { checks: [{ checkId: check.checkId, result: { status: 'up', observedAt: startedAt } }] },
            });

            const stoppedAt = startedAt + check.periodMs;
            await observe(stoppedAt);
            expect(await readHistory()).toMatchObject({
                source: { sourceInstanceId, subject },
                projection: { checks: [{ checkId: check.checkId,
                    result: { status: 'down', observedAt: stoppedAt },
                    recentResults: expect.arrayContaining([
                        expect.objectContaining({ status: 'up', observedAt: startedAt }),
                        expect.objectContaining({ status: 'down', observedAt: stoppedAt }),
                    ]),
                    history: { uptimePercent: 50 },
                }] },
            });
        } finally {
            if (listener.listening) await closeListener();
            await mounted.dispose();
        }
    });

    it.each(['requester-only', 'same-selector', 'unknown-installer'] as const)('commits Check now to the requester Account (%s)', async layout => {
        await withSharedHealthCheck(layout, async ({ installed, requester, checkNow, sourceInstanceId, check }) => {
            requester.tick('up');
            const installedHistory = [...installed.rows];
            const installedReads = installed.read.mock.calls.length;
            await expect(checkNow()).resolves.toMatchObject({ status: 'up', observedAt: requester.now() });
            expect(requester.rows.get(healthResultCheckpointKey(sourceInstanceId))?.value).toMatchObject({
                current: { checks: [{ checkId: check.checkId, result: { status: 'up', observedAt: requester.now() } }] },
            });
            expect([...installed.rows]).toEqual(installedHistory);
            expect(installed.read).toHaveBeenCalledTimes(installedReads);
        });
    });

    it('preserves a requester refusal and gives no access to the installed Account saved check', async () => {
        await withSharedHealthCheck('refusal', async ({ installed, requester, checkNow, sourceInstanceId }) => {
            const installedHistory = [...installed.rows];
            const installedReads = installed.read.mock.calls.length;
            requester.arm({ ...definition, sourceInstanceId: 'health:other' });
            requester.read.mockRejectedValueOnce(new PluginError({ code: 'deployment_access_denied', retryable: false }));
            await expect(checkNow()).rejects.toMatchObject({ code: 'deployment_access_denied', retryable: false });
            expect(requester.read).toHaveBeenCalledExactlyOnceWith(
                { sourceInstanceId, checkIds: ['http'] }, expect.anything(),
            );
            requester.remove();
            await expect(checkNow()).rejects.toMatchObject({ code: 'health_check_result_unavailable' });
            expect(requester.rows.size).toBe(0);
            expect(requester.admissions).toEqual([]);
            expect(requester.read).toHaveBeenCalledTimes(1);
            expect([...installed.rows]).toEqual(installedHistory);
            expect(installed.read).toHaveBeenCalledTimes(installedReads);
        });
    });

    it('preserves the typed refusal when the requester catalog denies the check', async () => {
        await withSharedHealthCheck('catalog-refusal', async ({ requester, checkNow }) => {
            requester.refuseCatalog(new PluginError({ code: 'requester_sign_in_missing', retryable: false, details: { reason: 'denied' } }));
            await expect(checkNow()).rejects.toMatchObject({
                code: 'requester_sign_in_missing', retryable: false, details: { reason: 'denied' },
            });
            expect(requester.read).not.toHaveBeenCalled();
            expect(requester.rows.size).toBe(0);
        });
    });

    it('settles two requester presses during a due pass and commits the requester failure alert once', async () => {
        await withSharedHealthCheck('overlap', async ({ installed, requester, check, checkNow, observe, sourceInstanceId }) => {
            requester.tick('up');
            await observe();
            const installedHistory = [...installed.rows];
            const installedAdmissions = installed.admissions.length;
            const entered = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            vi.setSystemTime(Date.now() + check.periodMs);
            requester.tick('down');
            const dueAt = requester.now();
            requester.read.mockImplementationOnce(async () => {
                entered.resolve();
                await release.promise;
                return [{ checkId: 'http', result: result('down', dueAt) }];
            }).mockImplementationOnce(async () => {
                requester.tick('down');
                return [{ checkId: 'http', result: result('down', requester.now()) }];
            }).mockImplementationOnce(async () => {
                requester.tick('down');
                return [{ checkId: 'http', result: result('down', requester.now()) }];
            });
            const due = observe();
            await Promise.race([entered.promise, due.then(() => { throw new Error('Expected the due probe'); })]);
            const presses = Promise.allSettled([checkNow(), checkNow()]);
            try {
                await new Promise<void>(resolve => setImmediate(resolve));
            } finally {
                release.resolve();
            }
            await due;
            expect(await presses).toMatchObject([
                { status: 'fulfilled', value: { status: 'down', observedAt: dueAt + 1000 } },
                { status: 'fulfilled', value: { status: 'down', observedAt: dueAt + 2000 } },
            ]);
            expect(requester.read).toHaveBeenCalledTimes(4);
            expect(requester.rows.get(healthResultCheckpointKey(sourceInstanceId))?.value).toMatchObject({
                current: { checks: [{ checkId: 'http', result: { status: 'down', observedAt: dueAt + 2000 },
                    recentResults: expect.arrayContaining([dueAt, dueAt + 1000, dueAt + 2000]
                        .map(observedAt => expect.objectContaining({ status: 'down', observedAt }))) }] },
            });
            expect(requester.admissions).toHaveLength(1);
            expect(requester.admissions[0]?.payload).toMatchObject({ sourceInstanceId, transition: 'failed' });
            expect([...installed.rows]).toEqual(installedHistory);
            expect(installed.admissions).toHaveLength(installedAdmissions);
        });
    });

    it('commits the installed Account press with an unknown installer and keeps one failure alert', async () => {
        await withSharedHealthCheck('unknown-own-account', async ({ installed, check, checkNow, wakeInstalled, sourceInstanceId }) => {
            const catalogReads = () => installed.execute.mock.calls.filter(([id]) => id === 'automation.event.sources.list').length;
            const initialCatalogReads = catalogReads();
            installed.tick('down');
            await expect(checkNow()).resolves.toMatchObject({ status: 'down', observedAt: installed.now() });
            const admissionEntered = Promise.withResolvers<void>();
            const releaseAdmission = Promise.withResolvers<void>();
            const execute = installed.execute.getMockImplementation()!;
            installed.execute.mockImplementation(async (id, input) => {
                if (id === 'automation.event.admit') {
                    admissionEntered.resolve();
                    await releaseAdmission.promise;
                }
                return execute(id, input);
            });
            installed.tick('down');
            const press = checkNow();
            const settled = press.then(() => 'returned' as const);
            try {
                await Promise.race([admissionEntered.promise, settled]);
                await expect(Promise.race([settled, new Promise(resolve => setImmediate(() => resolve('pending')))]))
                    .resolves.toBe('pending');
            } finally {
                releaseAdmission.resolve();
            }
            await expect(press).resolves.toMatchObject({ status: 'down', observedAt: installed.now() });
            expect(catalogReads()).toBe(initialCatalogReads + 2);
            vi.setSystemTime(Date.now() + check.periodMs);
            installed.tick('down');
            await wakeInstalled();
            expect(installed.admissions).toHaveLength(1);
            expect(installed.admissions[0]?.payload).toMatchObject({ sourceInstanceId, transition: 'failed' });
        });
    });

    it('keeps the failed and recovered manual Key flow results after reopening', async () => {
        const subject = { kind: 'environment', environmentId: 'batch-sqlite' } as const;
        const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
        const kind = TELEMETRY_KEY_FLOW_HEALTH_KIND_V1;
        const check = { checkId: 'key-flow', kind, binding: { kind: 'healthCheck' as const }, periodMs: 300_000,
            consecutiveFailuresBeforeAlerting: 1, config: { environmentId: subject.environmentId, serviceName: 'batch',
                windowMs: 1000, measure: { kind: 'route', routes: [{ method: 'GET', route: '/shipments' }], statistic: 'p95' }, threshold: { operator: 'above', value: 50 } } };
        const configured: HealthCheckSourceConfigV1 = { ...source, subject, checks: [check] };
        const f = fixture(configured, undefined, undefined, { ...definition, sourceInstanceId, sourceConfig: configured });
        const sqlite = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(sqlite.db);
        const lifetime = new AbortController();
        const storage = { daemon: { database: async () => sqlite.db } } as unknown as PluginServices['storage'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const chosenMachine = { machineId: materialization.machineId, installationId: 'fixture-installation' };
        const requesterAccount = { accountId: 'batch-owner' };
        const localId = databaseActionLocalIdV1(TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1);
        const telemetryServices = {
            healthChecks: { readSource: async () => configured, readCollectorTelemetry: async () => ({ kind: 'local' as const }) },
            deploymentTelemetry: { readAssignments: async () => [{
                environmentId: subject.environmentId, tokenHash: null,
                capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }),
            }] },
        } as unknown as Pick<PluginServices, 'healthChecks' | 'deploymentTelemetry'>;
        const telemetry = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: telemetryServices });
        const evaluate = async (selector: { sourceInstanceId: string; checkId: string }, account = requesterAccount) =>
            HealthCheckResultV1Schema.parse(await telemetry.invokeAction(localId, selector, { chosenMachine, requesterAccount: account }));
        const context = { ...f.context, chosenMachine, requesterAccount, signal: lifetime.signal };
        const services = { healthChecks: context.services.healthChecks, storage: context.services.storage };
        const actions = await createPluginTestkit({ manifest: plugin.manifest,
            module: { activate: plugin.activate, activateAccount }, services });
        f.read.mockImplementation(async ({ sourceInstanceId, checkIds }: { sourceInstanceId: string; checkIds: readonly string[] }) =>
            Promise.all(checkIds.map(async checkId => ({ checkId, result: await evaluate({ sourceInstanceId, checkId }) }))));
        const observeAt = async (observedAt: number, durationMs: number) => {
            vi.setSystemTime(observedAt);
            await lease.runtime.store.write([{ id: String(observedAt), kind: 'span', source: 'otlp',
                worktree: 'environment:batch-sqlite', at: observedAt - 100, serviceName: 'batch', spanKind: 2,
                endpointMethod: 'GET', endpointRoute: '/shipments', durationMs }]);
        };
        let observer: Promise<void> | undefined;
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const startedAt = Date.UTC(2026, 11, 16, 1, 0);
            await observeAt(startedAt, 10);
            const first = new Promise<void>(resolve => f.onSourceReport(resolve));
            observer = runHealthCheckObserver(context);
            await Promise.race([first, observer]);
            const readHistory = async () => {
                const reopened = await createPluginTestkit({ manifest: plugin.manifest,
                    module: { activate: plugin.activate, activateAccount }, services });
                try {
                    const page = await reopened.invokeAction(HEALTH_RESULTS_ACTION_ID, { sourceInstanceIds: [sourceInstanceId] });
                    return healthResultProjectionPageSchema.parse(page).items[0];
                } finally { await reopened.dispose(); }
            };
            expect(await readHistory()).toMatchObject({ key: healthResultCheckpointKey(sourceInstanceId),
                projection: { checks: [{ checkId: check.checkId, result: { status: 'up', observedAt: startedAt } }] } });
            const checkNow = (allowed = true) => runSavedHealthCheck({ subject, check, signal: lifetime.signal },
                (action, input, { signal }) => actions.invokeAction(action.localId, input, {
                    chosenMachine, requesterAccount,
                    surface: 'plugin', agentCaller: true, sessionId: 'agent-session', signal,
                    // Each admitted invocation's host service carries its own Account access.
                    services: { ...services, healthChecks: { ...services.healthChecks, async read({ sourceInstanceId, checkIds }) {
                        if (!allowed) throw new PluginError({ code: 'deployment_access_denied' });
                        return Promise.all(checkIds.map(async checkId => ({ checkId,
                            result: await evaluate({ sourceInstanceId, checkId }, requesterAccount) })));
                    } } },
                }));
            await observeAt(startedAt + 2000, 90);
            await expect(checkNow(false)).rejects.toMatchObject({ code: 'deployment_access_denied' });
            expect((await readHistory())?.projection.checks[0]?.result.observedAt).toBe(startedAt);
            const failed = await checkNow();
            expect(failed).toMatchObject({ status: 'degraded', observedAt: startedAt + 2000 });
            await observeAt(startedAt + 4000, 10);
            const recovered = await checkNow();
            expect(recovered).toMatchObject({ status: 'up', observedAt: startedAt + 4000 });
            expect(await readHistory()).toMatchObject({ key: healthResultCheckpointKey(sourceInstanceId),
                projection: { checks: [{ checkId: check.checkId, recentResults: expect.arrayContaining([
                    expect.objectContaining({ status: failed.status, observedAt: failed.observedAt }),
                    expect.objectContaining({ status: recovered.status, observedAt: recovered.observedAt }),
                ]) }] } });
        } finally {
            lifetime.abort();
            await observer;
            await actions.dispose();
            await telemetry.dispose();
            await lease.release();
            sqlite.close();
            vi.useRealTimers();
        }
    });

    it('offers one failed-transition occurrence for the saved endpoint check only while its Workflow trigger is armed', async () => {
        const subject = { kind: 'environment', environmentId: 'production' } as const;
        const source = { ...subject, serverId: 'home' };
        const partition = 'environment:production';
        const chosenMachine = { machineId: materialization.machineId, installationId: 'installed' };
        const sqlite = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(sqlite.db);
        const lifetime = new AbortController();
        const storage = { daemon: { database: async () => sqlite.db } } as unknown as PluginServices['storage'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: lifetime.signal, services: { storage } });
        const capabilities = resolveDeploymentTelemetryCapabilitiesV1({ metrics: true, traces: true });
        let savedSource: HealthCheckSourceConfigV1;
        const telemetryServices = {
            storage,
            deploymentDatabases: { admitTelemetryRead: async () => ({
                environment: { ...source, revision: 1 }, collectorMachineId: chosenMachine.machineId, capabilities,
            }) },
            deploymentTelemetry: { readAssignments: async () => [{ environmentId: source.environmentId, tokenHash: null, capabilities }] },
            healthChecks: { readSource: async () => savedSource },
        } as unknown as Pick<PluginServices, 'deploymentDatabases' | 'deploymentTelemetry' | 'healthChecks' | 'storage'>;
        const telemetry = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: telemetryServices });
        const health = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
            healthChecks: { setup: async ({ sourceConfig }) => HealthCheckSourceConfigV1Schema.parse(sourceConfig) } as PluginServices['healthChecks'],
        } });
        const capture = async (now: number, durationMs: number) => {
            vi.setSystemTime(now);
            await lease.runtime.store.write([
                { id: `selected-${now}`, kind: 'span', source: 'otlp', worktree: partition, at: now - 50,
                    serviceName: 'shop', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/checkout', durationMs },
                { id: `other-${now}`, kind: 'span', source: 'otlp', worktree: partition, at: now - 50,
                    serviceName: 'admin', spanKind: 2, endpointMethod: 'POST', endpointRoute: '/checkout', durationMs: 200 },
            ]);
        };
        let subscription: ReturnType<NonNullable<ReturnType<typeof createHealthCheckSourceAdapter>['subscribeWake']>> | undefined;
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            await capture(1000, 10);
            const endpointPage = DatabaseCaptureEndpointsListResultV1Schema.parse(await telemetry.invokeAction(
                databaseActionLocalIdV1(DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1), { source, page: { limit: 10 } }));
            if (!endpointPage.ok) throw new Error('Expected selected production endpoint evidence');
            const selected = endpointPage.items.find(item => item.serviceName === 'shop' && item.method === 'POST' && item.route === '/checkout');
            if (!selected) throw new Error('Expected POST /checkout for shop');
            const checkId = 'checkout-latency';
            const configured = PluginEventAutomationSetupResultV1Schema.parse(await health.invokeAction(HEALTH_CHECK_SETUP_ACTION_REF_V1.localId, {
                v: 1, subject, checks: [{ checkId, kind: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1, binding: { kind: 'healthCheck' },
                    config: { environmentId: subject.environmentId, serviceName: selected.serviceName, windowMs: 1000,
                        measure: { kind: 'route', routes: [{ method: selected.method, route: selected.route }], statistic: 'p95' },
                        threshold: { operator: 'above', value: 50 } },
                    periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }],
            }));
            savedSource = HealthCheckSourceConfigV1Schema.parse(configured.sourceConfig);
            const status = { ...definition, sourceInstanceId: configured.sourceInstanceId, sourceConfig: configured.sourceConfig,
                observationOnly: { kind: 'observationOnly' as const } };
            const f = fixture(savedSource, undefined, undefined, status);
            subscription = f.adapter.subscribeWake?.(async () => {});
            f.read.mockImplementation(async ({ sourceInstanceId, checkIds }) => Promise.all(checkIds.map(async id => ({
                checkId: id,
                result: HealthCheckResultV1Schema.parse(await telemetry.invokeAction(
                    databaseActionLocalIdV1(TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1), { sourceInstanceId, checkId: id }, { chosenMachine })),
            }))));
            const events = () => f.admissions.filter(item => item.eventRef.localId === HEALTH_CHECK_EVENT_REFS_V1.failed.localId);
            const advance = async (now: number, durationMs: number) => {
                await capture(now, durationMs);
                f.clock(now);
                await f.accountChange({ entityIds: [], dataKvChanges: [{ pluginDomain: 'dataKv', pluginId: materialization.pluginId, full: true }] });
                await f.cycleWithExternalWake();
                expect(f.errors).toEqual([]);
            };
            await f.cycleWithExternalWake();
            await advance(3000, 90);
            expect(f.admissions.map(item => item.payload)).toContainEqual(expect.objectContaining({ checkId, transition: 'failed' }));
            expect(events()).toEqual([]);

            await advance(5000, 10);
            const eventRef = HEALTH_CHECK_EVENT_REFS_V1.failed;
            const selectedSubject = { kind: 'healthCheck', serverId: source.serverId,
                sourceInstanceId: configured.sourceInstanceId, checkId } as const;
            const setup = PluginEventAutomationSetupResultV1Schema.parse(await health.invokeAction(`${eventRef.localId}/setup`, {
                v: 1, serverId: selectedSubject.serverId, nativeSourceInstanceId: selectedSubject.sourceInstanceId,
            }));
            f.arm(AutomationEventSourceDefinitionV1Schema.parse({ ...definition, triggerId: 'checkout-failed', eventRef,
                subject: selectedSubject, sourceInstanceId: setup.sourceInstanceId, sourceConfig: setup.sourceConfig }));
            await advance(7000, 90);
            await advance(9000, 90);
            expect(events()).toMatchObject([{ payload: { checkId, transition: 'failed' }, occurredAt: 7000,
                definitions: [{ triggerId: 'checkout-failed' }],
                subjectContexts: [{ role: 'operand', subject: selectedSubject }, expect.anything()] }]);
            await advance(11000, 10);
            await advance(13000, 90);
            expect(events()).toHaveLength(2);
            expect(events()[1]?.occurrenceId).not.toBe(events()[0]?.occurrenceId);
        } finally {
            subscription?.dispose();
            vi.useRealTimers();
            await health.dispose();
            await telemetry.dispose();
            await lease.release();
            sqlite.close();
        }
    });

    it.each(['current', 'pending', 'acknowledgement', 'unauthorized', 'invalid content'] as const)('settles %s Account KV failures through the native observer', async phase => {
        // The HTTP boundary retains the opaque Account row and implements only
        // server CAS. Both logical writes use the real Account KV owner.
        let revision: number | 'absent' = 'absent';
        let content: unknown;
        let interleave = true;
        let pendingRetained = false;
        const permanent = phase === 'unauthorized' || phase === 'invalid content';
        const host = createAccountPluginDataStorageHost({ contracts: [],
            readCredentials: async () => ({ token: 'health-test', encryption: null }),
            isCurrentAccount: () => true, resolveAccountScopeKey: () => 'health-cas',
            resolveBaseUrl: () => 'https://health.example.test',
            resolveAccountEncryptionCurrentness: async () => ({ mode: 'plain', version: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } }),
            http: {
                async get() {
                    if (phase === 'unauthorized') return { status: 401, data: { error: 'unauthorized' } };
                    if (phase === 'invalid content') return { status: 200,
                        data: { status: 'present', revision: 0, content: { t: 'plain', v: { v: 1, values: { invalid: { version: -1, value: null } } } } } };
                    return { status: 200, data: revision === 'absent' ? { status: 'absent' }
                    : { status: 'present', revision, content } }; },
                async post(_url, body) {
                    const request = PluginAccountStorageMutationRequestV1Schema.parse(JSON.parse(body));
                    const row = request.content?.t === 'plain' ? PluginAccountStorageRowV1Schema.parse(request.content.v) : undefined;
                    const entry = Object.entries(row?.values ?? {}).find(([key]) => key !== 'health:other-source')?.[1];
                    const cursor = entry && !('deleted' in entry) && entry.value && typeof entry.value === 'object' && !Array.isArray(entry.value)
                        ? entry.value : undefined;
                    const hasPending = Array.isArray(cursor?.pending) && cursor.pending.length > 0;
                    const selectedPhase = hasPending ? 'pending' : Array.isArray(cursor?.checks) && cursor.checks.length ? 'acknowledgement' : 'current';
                    if (interleave && cursor && selectedPhase === phase) {
                        interleave = false;
                        await competing.kv.set('health:other-source', { probe: 'up' }, { expectedVersion: 'absent' });
                    }
                    if (request.expectedRevision !== revision) return { status: 200,
                        data: { status: 'conflict', revision: revision === 'absent' ? 0 : revision } };
                    revision = revision === 'absent' ? 0 : revision + 1;
                    content = request.content;
                    pendingRetained = hasPending;
                    return { status: 200, data: { status: 'updated', revision } };
                },
            },
        });
        const binding = { pluginId: materialization.pluginId, signal: new AbortController().signal, isOccurrenceCurrent: () => true };
        const account = host.bind({ ...binding, occurrenceId: 'observer' })!;
        const competing = host.bind({ ...binding, occurrenceId: 'other-observer' })!;
        // Below its alert threshold a failure saves only the current result, without a transition.
        const f = fixture({ ...source, checks: source.checks.map(check => ({ ...check,
            consecutiveFailuresBeforeAlerting: phase === 'current' ? 2 : 1 })) });
        const controller = new AbortController();
        const context = { ...f.context, signal: controller.signal, services: { ...f.context.services, storage: { account } } };
        const reports = () => vi.mocked(f.context.services.actions.execute).mock.calls
            .filter(([id]) => id === 'automation.event.source.status.report').map(([, input]) => input);
        let backoffClock: number | undefined;
        f.onSourceReport(() => {
            const report = reports().at(-1);
            if (report && typeof report === 'object' && 'state' in report && report.state === 'backingOff') backoffClock = f.now();
            if (report && typeof report === 'object' && 'state' in report
                && (report.state === 'attention' || permanent && report.state === 'backingOff'
                    || f.admissions.length > 0 && !pendingRetained && report.state === 'observing')) controller.abort();
        });
        await runCheckpointedPluginEventObserverV1({ context, source: f.adapter, now: f.now,
            sleep: async delayMs => { f.clock(f.now() + delayMs); } });
        if (permanent) {
            expect(reports().at(-1)).toMatchObject({ state: 'attention', nextRetryAt: null,
                code: phase === 'unauthorized' ? 'plugin_account_storage_unavailable' : 'plugin_collection_protocol_invalid' });
            expect(f.admissions).toEqual([]);
            expect(revision).toBe('absent');
            return;
        }
        expect(interleave).toBe(false);
        expect(reports()).toContainEqual(expect.objectContaining({ state: 'backingOff', code: 'plugin_account_kv_conflict' }));
        const backoff = reports().find(report => report && typeof report === 'object' && 'state' in report && report.state === 'backingOff');
        expect(backoff).toMatchObject({ nextRetryAt: backoffClock! + source.checks[0]!.periodMs });
        expect(await competing.kv.get('health:other-source')).toMatchObject({ value: { probe: 'up' } });
        expect(f.admissions).toHaveLength(phase === 'acknowledgement' ? 2 : 1);
        expect(new Set(f.admissions.map(admission => admission.occurrenceId)).size).toBe(1);
        expect(reports().filter(report => report && typeof report === 'object' && 'observedDelta' in report && report.observedDelta === 1)).toHaveLength(1);
        expect(f.admissions[0]?.payload).toMatchObject({ transition: 'failed' });
        const own = (await account.kv.list({ prefix: 'health:' })).items.find(row => row.key !== 'health:other-source');
        const saved = own && !('deleted' in own) ? own.value : undefined;
        expect(saved).toMatchObject({ checks: [{ checkId: 'http', status: 'down', ordinal: 1 }] });
        expect(saved).not.toHaveProperty('pending');
        const current = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved.current : undefined;
        expect(healthResultProjectionSchema.parse(current).checks[0]?.result.observedAt).toBeGreaterThan(1000);
    });

    it('retains saved source identity while a threshold transition awaits admission', async () => {
        const f = fixture();
        f.safe(false);
        await f.cycle();
        f.tick('down');
        await f.cycle();
        expect(f.writes.at(-1)).toMatchObject({
            source: { sourceInstanceId: definition.sourceInstanceId, subject: source.subject },
            pending: [{ checkId: 'http' }],
        });
    });
    it('consumes saved transitions across source identities with one seed and changed-key reads, without another probe', async () => {
        const f = fixture({ ...source, checks: source.checks.map(check => ({ ...check, consecutiveFailuresBeforeAlerting: 1 })) });
        await f.cycle();
        const listenerDefinition = { ...definition, sourceInstanceId: 'health-saved:account',
            eventRef: { ...definition.eventRef, localId: 'health-check-failed' },
            sourceConfig: { v: 1, serverId: 'home', observingSince: 0 } };
        const adapter = createHealthCheckSourceAdapter(f.now, f.context.services.events.host);
        const selected = adapter.decode(listenerDefinition);
        expect(selected).not.toBeNull();
        if (!selected) throw Error('Expected saved transition selector');
        const list = vi.spyOn(f.kv, 'list');
        const get = vi.spyOn(f.kv, 'get');
        const subscription = adapter.subscribeWake?.(async () => {});
        const input = { context: f.context, definition: listenerDefinition, definitions: [listenerDefinition], source: selected, isCurrent: async () => true };
        try {
            const failure = await adapter.observe(input);
            expect(failure.observations).toMatchObject([{ sourceInstanceId: 'health-saved:account',
                payload: { sourceInstanceId: definition.sourceInstanceId, checkId: 'http', transition: 'failed' },
                subjectContexts: [{ role: 'operand', subject: { kind: 'healthCheck', serverId: 'home',
                    sourceInstanceId: definition.sourceInstanceId, checkId: 'http' } },
                    { role: 'context', subject: { kind: 'machine', serverId: 'home', machineId: 'subject' } }] }]);
            if (failure.checkpoint) await adapter.save({ ...input, checkpoint: failure.checkpoint });
            expect(f.read).toHaveBeenCalledTimes(1);
            expect(list).toHaveBeenCalledTimes(1);
            expect(get).toHaveBeenCalledTimes(0);
            await f.accountChange({ entityIds: ['unrelated'], dataKvChanges: [{ pluginDomain: 'dataKv', pluginId: materialization.pluginId, keys: ['other:value'] }] });
            expect((await adapter.observe(input)).observations).toEqual([]);
            expect(list).toHaveBeenCalledTimes(1);
            expect(get).toHaveBeenCalledTimes(0);
            f.tick('up'); await f.cycle();
            get.mockClear();
            await f.accountChange({ entityIds: [], dataKvChanges: [{ pluginDomain: 'dataKv', pluginId: materialization.pluginId, keys: [...f.rows.keys()] }] });
            expect((await adapter.observe(input)).observations).toEqual([]);
            expect(list).toHaveBeenCalledTimes(1);
            expect(get).toHaveBeenCalledTimes(1);
            expect(f.read).toHaveBeenCalledTimes(2);
            const recoveredDefinition = { ...listenerDefinition, sourceInstanceId: 'health-saved:recovery',
                eventRef: { ...listenerDefinition.eventRef, localId: 'health-check-recovered' } };
            const recoveredSource = adapter.decode(recoveredDefinition);
            if (!recoveredSource) throw Error('Expected saved recovery selector');
            const recoveredInput = { ...input, definition: recoveredDefinition, definitions: [recoveredDefinition], source: recoveredSource };
            const recovery = await adapter.observe(recoveredInput);
            expect(recovery.observations).toMatchObject([{ sourceInstanceId: 'health-saved:recovery',
                payload: { sourceInstanceId: definition.sourceInstanceId, checkId: 'http', transition: 'recovered' } }]);
            if (recovery.checkpoint) await adapter.save({ ...recoveredInput, checkpoint: recovery.checkpoint });
            expect((await adapter.observe(recoveredInput)).observations).toEqual([]);
            expect(list).toHaveBeenCalledTimes(1);
            expect(get).toHaveBeenCalledTimes(1);
            expect(f.read).toHaveBeenCalledTimes(2);
            f.tick('down'); await f.cycle();
            get.mockClear();
            await f.invalidate({ pluginIds: ['unrelated.plugin'] });
            expect((await adapter.observe(input)).observations).toEqual([]);
            expect(list).toHaveBeenCalledTimes(1);
            // A live cursor reset carries the existing empty source invalidation,
            // without a changed-key page or a transport reconnect.
            await f.invalidate({});
            const reset = await adapter.observe(input);
            expect(reset.observations).toMatchObject([{ payload: { transition: 'failed', observedAt: f.now() } }]);
            expect(list).toHaveBeenCalledTimes(2);
            expect(get).toHaveBeenCalledTimes(0);
            expect(f.read).toHaveBeenCalledTimes(3);
        } finally { subscription?.dispose(); }
    });
    it('keeps a migrated native-source listener exact while an omitted selector spans saved sources', async () => {
        const configured = { ...source, checks: source.checks.map(check => ({ ...check, consecutiveFailuresBeforeAlerting: 1 })) };
        const f = fixture(configured);
        const otherSource = { ...configured, subject: { kind: 'machineService' as const, machineId: 'other-machine', serviceId: 'other-service' } };
        const other = fixture(otherSource, ['health-status'], 1, { ...definition,
            sourceInstanceId: 'health:other', sourceConfig: otherSource });
        await f.cycle();
        await other.cycle();
        for (const [key, row] of other.rows) f.rows.set(key, row);
        const adapter = createHealthCheckSourceAdapter(f.now, f.context.services.events.host);
        const listener = { ...definition, sourceInstanceId: 'health-saved:migrated',
            eventRef: { ...definition.eventRef, localId: 'health-check-failed' },
            sourceConfig: { v: 1, serverId: 'home', observingSince: 0, nativeSourceInstanceId: definition.sourceInstanceId } };
        const selected = adapter.decode(listener);
        expect(selected).not.toBeNull();
        if (!selected) throw Error('Expected migrated exact saved selector');
        const exact = await adapter.observe({ context: f.context, definition: listener, definitions: [listener],
            source: selected, isCurrent: async () => true });
        expect(exact.observations.map(value => value.payload)).toEqual([
            expect.objectContaining({ sourceInstanceId: definition.sourceInstanceId, transition: 'failed' }),
        ]);
        const any = { ...listener, sourceInstanceId: 'health-saved:any', sourceConfig: { v: 1, serverId: 'home', observingSince: 0 } };
        const anySource = adapter.decode(any);
        if (!anySource) throw Error('Expected Account-wide saved selector');
        const all = await adapter.observe({ context: f.context, definition: any, definitions: [any],
            source: anySource, isCurrent: async () => true });
        expect(all.observations.map(value => value.payload)).toEqual(expect.arrayContaining([
            expect.objectContaining({ sourceInstanceId: definition.sourceInstanceId }), expect.objectContaining({ sourceInstanceId: 'health:other' }),
        ]));
        expect(all.observations).toHaveLength(2);
        expect(f.read).toHaveBeenCalledTimes(1);
        expect(other.read).toHaveBeenCalledTimes(1);
    });
    it('reads additive nested checkpoint diagnostics without accepting invalid known fields', async () => {
        const f = fixture();
        await f.cycle();
        const [key, entry] = [...f.rows][0]!;
        if (!entry || !('value' in entry) || !entry.value || typeof entry.value !== 'object' || Array.isArray(entry.value)) throw Error('Expected checkpoint');
        const value = entry.value;
        const current = healthResultProjectionSchema.parse(value.current);
        const withCause = (httpStatus: number | string) => ({ ...value, futureCheckpoint: true, current: { ...current,
            checks: current.checks.map(check => ({ ...check, result: { ...check.result, cause: { kind: 'http', vantage: 'outside',
                observerMachineId: 'observer', httpStatus, futureDiagnostic: { detail: true } } } })) } });
        // Another writer replaced the row, so the observer has to read it again.
        f.rows.set(key, { version: entry.version + 1, value: withCause(503) });
        f.tick('up'); await f.cycle();
        expect(f.errors).toEqual([]);
        const latest = f.rows.get(key)!;
        if (!('value' in latest)) throw Error('Expected checkpoint');
        f.rows.set(key, { version: latest.version + 1, value: withCause('503') });
        f.tick('up'); await f.cycle();
        expect(f.errors).toHaveLength(1);
    });
    it('publishes a new exact saved failure while the native occurrence still awaits admission', async () => {
        const configured = { ...source, checks: source.checks.map(check => ({ ...check, consecutiveFailuresBeforeAlerting: 1 })) };
        const f = fixture(configured);
        f.safe(false);
        await f.cycle();
        const original = f.admissions[0]!;
        expect(original.payload).toMatchObject({ transition: 'failed', observedAt: f.now() });

        const listener = { ...definition, sourceInstanceId: 'health-saved:diagnose',
            eventRef: { ...definition.eventRef, localId: 'health-check-failed' },
            sourceConfig: { v: 1, serverId: 'home', observingSince: f.now() + 1, nativeSourceInstanceId: definition.sourceInstanceId } };
        const adapter = createHealthCheckSourceAdapter(f.now, f.context.services.events.host);
        const selected = adapter.decode(listener);
        if (!selected) throw Error('Expected exact saved selector');
        const input = { context: f.context, definition: listener, definitions: [listener], source: selected, isCurrent: async () => true };
        const subscription = adapter.subscribeWake?.(async () => {});
        try {
            expect((await adapter.observe(input)).observations).toEqual([]);
            f.tick('up'); await f.cycle();
            f.tick('down'); await f.cycle();
            expect(f.admissions.map(item => item.occurrenceId)).toEqual([
                original.occurrenceId, original.occurrenceId, original.occurrenceId,
            ]);
            await f.accountChange({ entityIds: [], dataKvChanges: [{ pluginDomain: 'dataKv', pluginId: materialization.pluginId, full: true }] });
            const failure = await adapter.observe(input);
            expect(failure.observations).toMatchObject([{
                eventRef: listener.eventRef,
                occurredAt: f.now(), payload: { transition: 'failed', checkId: 'http' },
                subjectContexts: [expect.objectContaining({ role: 'operand', subject: { kind: 'healthCheck',
                    serverId: 'home', sourceInstanceId: definition.sourceInstanceId, checkId: 'http' } }), expect.anything()],
            }]);
            expect(failure.observations[0]!.occurrenceId).not.toBe(original.occurrenceId);
            if (!failure.checkpoint) throw Error('Expected saved failure acknowledgement');
            await adapter.save({ ...input, checkpoint: failure.checkpoint });

            f.safe(true);
            await f.cycle();
            await f.cycle();
            expect(f.admissions.at(-1)).toMatchObject({ occurrenceId: failure.observations[0]!.occurrenceId,
                payload: { transition: 'failed', observedAt: f.now() } });
            await f.accountChange({ entityIds: [], dataKvChanges: [{ pluginDomain: 'dataKv', pluginId: materialization.pluginId, full: true }] });
            expect((await adapter.observe(input)).observations).toEqual([]);
        } finally { subscription?.dispose(); }
    });
    it('acknowledges an admitted transition after a newer current result without losing that result', async () => {
        const configured = { ...source, checks: source.checks.map(check => ({ ...check, consecutiveFailuresBeforeAlerting: 1 })) };
        const f = fixture(configured);
        const input = { context: f.context, definition, definitions: [definition], source: configured, isCurrent: async () => true };
        const failed = await f.adapter.observe(input);
        if (!failed.checkpoint) throw Error('Expected failed transition checkpoint');
        f.tick('up'); await f.adapter.observe(input);
        await f.adapter.save({ ...input, checkpoint: failed.checkpoint });
        expect(f.writes.at(-1)).toMatchObject({ current: { checks: [{ result: { status: 'up', observedAt: 2000 } }] } });
        f.tick('up');
        const recovery = await f.adapter.observe(input);
        expect(recovery.observations[0]?.payload).toMatchObject({ transition: 'recovered' });
        expect(f.read).toHaveBeenCalledTimes(3);
    });
    it('retains the known latest failed sample when upgrading an old checkpoint with incomplete history', () => {
        const previous = healthResultProjectionSchema.parse({ v: 1, members: [], checks: [{ checkId: 'http', result: result('down', 10) }] }).checks[0]!;
        expect(previous.recentResults).toBeUndefined();
        expect(retainHealthResult(previous, 'http', result('down', 10)).recentResults).toBeUndefined();
        const next = retainHealthResult(previous, 'http', result('down', 20));
        expect(next).toMatchObject({ recentResults: [{ observedAt: 10 }, { observedAt: 20 }],
            recentResultsCoverage: 'partial', failingSince: 10, failureStreak: 2 });
        expect(retainHealthResult(next, 'http', result('up', 30))).toMatchObject({ failingSince: null, failureStreak: 0 });
    });
    it('enrolls one failed-event observation through failure Notice and recovery', async () => {
        const artifacts = createPlainAccountArtifactHttpBoundary();
        const environment = createDeploymentEnvironmentDetailV1();
        const configured: HealthCheckSourceConfigV1 = { ...source,
            subject: { kind: 'environment', environmentId: environment.environment.id },
            checks: source.checks.map(check => ({ ...check, consecutiveFailuresBeforeAlerting: 1 })) };
        const rows = new Map<string, AutomationDefinitionDetail>();
        // Automation HTTP persistence is the boundary. Enrollment, private-definition
        // codecs, source observation and Notice publication all run their real owners.
        const enrollment = createAccountWorkflowTriggerActions({
            resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
            randomBytes: length => new Uint8Array(length).fill(3), newId: () => crypto.randomUUID(),
            automations: {
                list: async () => ({ automations: [...rows.values()], nextCursor: null }),
                listDetails: async () => ({ automations: [...rows.values()], nextCursor: null }),
                get: async id => rows.get(id) ?? null,
                create: async input => {
                    const row = AutomationDefinitionDetailSchema.parse({ id: input.automationId, name: input.name,
                        description: input.description ?? null, enabled: input.enabled, targetType: null, existingSessionId: null,
                        templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, scheduleOccurrences: [],
                        workflowDefinitionId: null, scopeSessionId: null, observationOnly: input.observationOnly, assignments: [],
                        triggers: input.triggers.map(({ triggerId, trigger }) => {
                            if (trigger.kind !== 'pluginEvent' || 'triggerDefinitionEnvelope' in trigger
                                || trigger.observationTransport.kind !== 'checkpointedPull') throw new Error('Unexpected enrollment');
                            const sourceSelectorId = definition.sourceSelectorId;
                            return { kind: 'pluginEvent', id: triggerId, revision: 0, enabled: trigger.enabled,
                                createdAt: 1, updatedAt: 1, eventRef: trigger.eventRef, sourceSelectorId,
                                sourceContractVersion: trigger.sourceContractVersion, sourceStatus: null, sourceCatalogStatus: null,
                                observation: { kind: 'checkpointedPull', watcher: { ...materialization, machineInstallationId: 'installed' } },
                                triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
                                    binding: { v: 1, automationId: input.automationId, triggerId, triggerRevision: 0,
                                        triggerKind: 'pluginEvent', eventRef: trigger.eventRef, sourceSelectorId },
                                    definition: { v: 1, sourceInstanceId: trigger.sourceInstanceId, sourceConfig: trigger.sourceConfig,
                                        displayLabel: trigger.displayLabel, filter: trigger.filter, maximumObservationAgeMs: trigger.maximumObservationAgeMs,
                                        automationDisplay: trigger.automationDisplay } })) };
                        }) });
                    rows.set(row.id, row); return row;
                },
                reconcile: async () => { throw new Error('Unexpected enrollment update'); },
                delete: async () => { throw new Error('Unexpected enrollment removal'); },
            },
        });
        const saved = await enrollment.add({ observationOnly: { kind: 'observationOnly' }, includeEventDefinition: true,
            trigger: { kind: 'pluginEvent', enabled: true, eventRef: { ...definition.eventRef, localId: 'health-check-failed' },
                sourceInstanceId: definition.sourceInstanceId, sourceContractVersion: definition.sourceContractVersion,
                sourceConfig: configured, displayLabel: 'Saved health checks', observationTransport: definition.observationTransport,
                filter: null, maximumObservationAgeMs: null } });
        const persisted = rows.get(saved.set.automationId)?.triggers[0];
        const privateDefinition = saved.triggerDefinition?.definition;
        if (persisted?.kind !== 'pluginEvent' || !privateDefinition) throw new Error('Expected saved observation');
        const noticeDefinition = AutomationEventSourceDefinitionV1Schema.parse({ ...definition,
            sourceInstanceId: privateDefinition.sourceInstanceId, sourceConfig: privateDefinition.sourceConfig,
            filter: privateDefinition.filter,
            maximumObservationAgeMs: privateDefinition.maximumObservationAgeMs,
            automationId: saved.set.automationId, triggerId: saved.triggerId, triggerRevision: saved.triggerRevision,
            eventRef: persisted.eventRef, sourceSelectorId: persisted.sourceSelectorId, observationOnly: { kind: 'observationOnly' } });
        const f = fixture(configured, [noticeDefinition.eventRef.localId], noticeDefinition.triggerRevision, noticeDefinition);
        const publish = createConfiguredHealthCheckNotices({ credentials: artifacts.credentials,
            serverId: environment.environment.serverId, serverHttpBaseUrl: 'https://health-notices.test',
            machineId: materialization.machineId, readService: async () => null, readEnvironment: async () => environment });
        await f.cycle();
        expect(f.errors).toEqual([]);
        expect(f.admissions).toHaveLength(1);
        await publish({ caller: materialization, definition: noticeDefinition, admitted: false,
            signal: f.context.signal, observation: f.admissions[0]! });
        expect([...artifacts.rows.values()].map(row => decodePlainArtifactStoredContent(String(row.header))))
            .toEqual([expect.objectContaining({ healthPhase: 'open' })]);
        f.tick('up'); await f.cycle();
        expect(f.errors).toEqual([]);
        expect(f.admissions).toHaveLength(2);
        await publish({ caller: materialization, definition: noticeDefinition, admitted: false,
            signal: f.context.signal, observation: f.admissions[1]! });
        expect([...artifacts.rows.values()].map(row => decodePlainArtifactStoredContent(String(row.header))))
            .toEqual([expect.objectContaining({ healthPhase: 'recovered' })]);
    });
    it.each(['incumbent served', 'outside leaf unavailable at failure'] as const)(
        'holds a native renewal failure until later matching TLS replacement and recovers only its Domain item (%s)', async failureCycle => {
        const artifacts = createPlainAccountArtifactHttpBoundary();
        const environment = createDeploymentEnvironmentDetailV1();
        environment.environment.protection = 'production';
        environment.environment.controllerMachineId = materialization.machineId;
        const subject = { kind: 'environment' as const, environmentId: environment.environment.id };
        const target = { kind: 'domain' as const, environmentId: subject.environmentId, domainId: 'secured-domain',
            targetLinkId: environment.environment.runtimeTargetLinkId!, domainRevision: 1, targetLinkRevision: 1,
            hostname: 'secured.example.test', healthCheck: { path: '/ready', expectStatus: 204 } };
        const configured: HealthCheckSourceConfigV1 = { ...source, subject, checks: [
            { ...source.checks[0]!, config: {}, consecutiveFailuresBeforeAlerting: 1,
                binding: { kind: 'domain', domainId: target.domainId, targetLinkId: target.targetLinkId, condition: 'domain_probe_failed' } },
            { checkId: 'certificate', kind: { pluginId: materialization.pluginId, localId: 'certificate' },
                config: {}, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1,
                binding: { kind: 'domain', domainId: target.domainId, targetLinkId: target.targetLinkId, condition: 'certificate_renewal_failed' } },
        ] };
        const noticeDefinition = AutomationEventSourceDefinitionV1Schema.parse({ ...definition, sourceConfig: configured,
            observationOnly: { kind: 'observationOnly' } });
        const f = fixture(configured, undefined, undefined, noticeDefinition);
        const incumbent = { fingerprint256: 'AA:BB', notBefore: 0, notAfter: 20_000 };
        const replacement = { fingerprint256: 'CC:DD', notBefore: 2500, notAfter: 30_000 };
        let leaf: typeof incumbent | null = incumbent;
        let certificateRenewal: DeploymentDomainCertificateRenewalObservationV1 | undefined;
        let vantage: 'outside' | 'sameMachine' = 'outside';
        let httpStatus = 204;
        let observer = f.adapter;
        const http = createPluginHttpFixture({ async request({ url }) {
            return { status: httpStatus, headers: {}, body: new Uint8Array(), ...(leaf ? { tlsPeer: { url, ...leaf } } : {}) };
        }, async requestStream({ url }) {
            return { status: httpStatus, headers: {}, finalUrl: url, chunks: (async function* () {})(), dispose: async () => {} };
        } });
        f.read.mockImplementation(async ({ sourceInstanceId, checkIds }) => Promise.all(checkIds.map(async checkId => {
            const admitted = { sourceInstanceId, checkId, subject, target, vantage,
                observer: { machineId: materialization.machineId, installationId: 'observer-installation' } } satisfies AdmittedHttpHealthCheckV1;
            const context = { signal: f.context.signal, http, now: f.now };
            const served = checkId === 'certificate' ? await readCertificateHealthCheckV1(admitted, context) : await readHttpHealthCheckV1(admitted, context);
            // The producer overlay supplies the signed Domain Action's DTO at the host boundary.
            const native = checkId === 'certificate' && certificateRenewal
                ? DeploymentDomainCertificateRenewalObservationV1Schema.parse(certificateRenewal) : undefined;
            return { checkId, result: HealthCheckResultV1Schema.parse(native ? { ...served, certificateRenewal: native } : served) };
        })));
        const publish = createConfiguredHealthCheckNotices({ credentials: artifacts.credentials,
            serverId: environment.environment.serverId, serverHttpBaseUrl: 'https://served-cert-notices.test',
            machineId: materialization.machineId, readService: async () => null, readEnvironment: async () => environment });
        let delivered = 0;
        async function cycle(time: number) {
            f.clock(time);
            await f.cycle(observer);
            expect(f.errors).toEqual([]);
            for (const observation of f.admissions.slice(delivered)) {
                await publish({ caller: materialization, definition: noticeDefinition, admitted: true, signal: f.context.signal, observation });
            }
            delivered = f.admissions.length;
        }
        const notices = () => Array.from(artifacts.rows, ([id, row]) => ({ id, version: row.bodyVersion,
            header: AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(String(row.header))) }));
        const currentCertificate = () => healthTransitionCursorStoredSchema.parse(f.writes.at(-1))
            .current?.checks.find(check => check.checkId === 'certificate')?.result;
        const successfulAttempt = (observedAt: number, lastAttemptAt: number, currentLeaf: typeof incumbent):
            DeploymentDomainCertificateRenewalObservationV1 => ({ kind: 'observed', observedAt, lastAttemptAt, currentLeaf, failureCode: null });

        await cycle(1000);
        expect(notices()).toEqual([]);
        expect(currentCertificate()).toMatchObject({ status: 'up', observedAt: 1000, cause: { ...incumbent, vantage: 'outside' } });

        if (failureCycle === 'outside leaf unavailable at failure') leaf = null;
        certificateRenewal = { kind: 'observed', observedAt: 2011, lastAttemptAt: 1450,
            failureCode: 'certificate_renewal_failed', currentLeaf: leaf };
        httpStatus = 503;
        await cycle(2000);
        expect(currentCertificate()).toMatchObject({ status: leaf ? 'up' : 'unknown', observedAt: 2000,
            cause: leaf ? { ...leaf, vantage: 'outside' } : { reason: 'certificate_unobserved', vantage: 'outside' },
            certificateRenewal });
        expect(f.admissions).toEqual(expect.arrayContaining([expect.objectContaining({ occurredAt: 1450,
            payload: expect.objectContaining({ checkId: 'certificate', transition: 'failed', observedAt: 1450, vantage: 'outside' }) })]));
        const opened = notices();
        expect(opened).toHaveLength(2);
        const certificate = opened.find(({ header: { source: noticeSource } }) => noticeSource.kind === 'host'
            && noticeSource.topic === 'service_health' && noticeSource.subject.kind === 'domain'
            && noticeSource.subject.condition === 'certificate_renewal_failed');
        expect(certificate?.header).toMatchObject({ type: 'blocked', healthPhase: 'open' });
        expect(opened.find(row => row.id !== certificate?.id)?.header).toMatchObject({ type: 'blocked', healthPhase: 'open',
            source: { subject: { kind: 'domain', condition: 'domain_probe_failed' } },
            body: 'The check failed. Answers 503, expected 204. Checked from outside.' });

        leaf = null;
        certificateRenewal = { kind: 'unknown' };
        await cycle(3000);
        expect(currentCertificate()).toMatchObject({ status: 'unknown', observedAt: 3000, cause: { reason: 'certificate_unobserved' } });
        leaf = replacement;
        certificateRenewal = undefined;
        await cycle(4000);
        expect(notices()).toEqual(opened);

        // A restart reloads the same open condition after both raw observations were overwritten.
        observer = createHealthCheckSourceAdapter(f.now);
        certificateRenewal = successfulAttempt(5011, 1450, replacement);
        await cycle(5000);
        expect(notices()).toEqual(opened);

        certificateRenewal = successfulAttempt(6011, 5500, { ...replacement, fingerprint256: 'EE:FF' });
        await cycle(6000);
        expect(notices()).toEqual(opened);

        leaf = incumbent;
        certificateRenewal = successfulAttempt(7011, 6500, incumbent);
        await cycle(7000);
        expect(notices()).toEqual(opened);

        leaf = replacement;
        vantage = 'sameMachine';
        certificateRenewal = successfulAttempt(8011, 7500, replacement);
        await cycle(8000);
        expect(notices()).toEqual(opened);
        expect(f.admissions).toHaveLength(2);

        vantage = 'outside';
        certificateRenewal = successfulAttempt(9011, 7500, replacement);
        await cycle(9000);
        expect(f.admissions).toHaveLength(3);
        expect(f.admissions.at(-1)?.payload).toMatchObject({ checkId: 'certificate', transition: 'recovered', observedAt: 9000, vantage: 'outside' });
        expect(notices()).toEqual(opened.map(row => row.id === certificate?.id ? expect.objectContaining({
            id: row.id, version: Number(row.version) + 1, header: expect.objectContaining({ type: 'update', healthPhase: 'recovered' }),
        }) : row));
        expect(f.read).toHaveBeenCalledTimes(9);
    });
    it('adopts an alert-only Environment source without probes, occurrences or a next check deadline', async () => {
        const f = fixture({ v: 1, subject: { kind: 'environment', environmentId: 'production' }, checks: [],
            alerts: { channels: [{ channelId: 'slack' }], phases: ['open', 'recovered'] } });
        const decoded = f.adapter.decode({ ...definition, sourceConfig: { v: 1,
            subject: { kind: 'environment', environmentId: 'production' }, checks: [],
            alerts: { channels: [{ channelId: 'slack' }], phases: ['open', 'recovered'] } } });
        expect(decoded).not.toBeNull();
        const observed = await f.adapter.observe({ context: f.context, definition, definitions: [definition],
            source: decoded!, isCurrent: async () => true });
        expect(observed.nextEligibleAt).toBeNull();
        await f.cycle();
        expect(f.read).not.toHaveBeenCalled();
        expect(f.admissions).toEqual([]);
        expect(f.writes).toEqual([]);
    });
    it.each(['uptime-kuma', 'gatus'] as const)('carries registered %s deliveries through shared D5 into one Domain C1 condition and recovery', async kind => {
        const artifacts = createPlainAccountArtifactHttpBoundary();
        const environment = createDeploymentEnvironmentDetailV1();
        environment.environment.controllerMachineId = materialization.machineId;
        environment.environment.protection = 'production';
        const endpoint = 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA';
        const mapped: HealthCheckSourceConfigV1 = { v: 1, subject: { kind: 'environment', environmentId: environment.environment.id },
            checks: [{ checkId: 'shop', kind: { pluginId: materialization.pluginId, localId: kind },
                binding: { kind: 'domain', domainId: 'shop-domain', targetLinkId: environment.environment.runtimeTargetLinkId!, condition: 'domain_probe_failed' },
                config: { ...(kind === 'uptime-kuma' ? { monitorId: '7' } : { endpointGroup: '', endpointName: 'Shop' }),
                    webhookEndpointId: endpoint, observingSince: 100 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 2 }] };
        const f = fixture(mapped, ['health-check-failed', 'health-check-recovered']);
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
            storage: { account: { kv: f.kv as AccountKvService } }, healthChecks: { readSource: async () => mapped },
            events: { plugin: { emit: async (localId: string, payload: JsonValue) => f.monitor(payload, localId) } },
        } });
        f.read.mockImplementation(async () => [{ checkId: 'shop', result: HealthCheckResultV1Schema.parse(await kit.invokeAction(`health/${kind}`,
            { sourceInstanceId: definition.sourceInstanceId, checkId: 'shop' })) }]);
        const noticeDefinition = AutomationEventSourceDefinitionV1Schema.parse({ ...definition, sourceConfig: mapped,
            observationOnly: { kind: 'observationOnly' } });
        const publish = createConfiguredHealthCheckNotices({ credentials: artifacts.credentials, serverId: environment.environment.serverId,
            serverHttpBaseUrl: 'https://monitor-notices.test', machineId: materialization.machineId,
            readService: async () => null, readEnvironment: async () => environment });
        const deliver = async (status: 'down' | 'up', receivedAtMs: number) => {
            const raw = JSON.stringify(kind === 'uptime-kuma' ? { monitor: { id: 7 }, heartbeat: { monitorID: 7, status: status === 'up' ? 1 : 0,
                time: new Date(Date.UTC(2026, 10, 10) + receivedAtMs).toISOString().replace('T', ' ').replace('Z', ''), msg: 'private provider body' },
                subject: { environmentId: 'forged-environment' } }
                : { endpointGroup: '', endpointName: 'Shop', status: status === 'up' ? 'RESOLVED' : 'TRIGGERED', msg: 'private provider body' });
            expect(await kit.invokeAction(`health/${kind}/receive`, { v: 1, endpoint: {
                webhookContribution: { pluginId: materialization.pluginId, localId: `health-${kind}` },
                sourceInstanceId: definition.sourceInstanceId, webhookEndpointId: endpoint },
                delivery: { deliveryId: `monitor-${receivedAtMs}`, providerDeliveryId: `monitor-${receivedAtMs}`, attempt: 1, replay: 0, receivedAtMs },
                request: { contentType: 'application/json', headers: [], rawBodyBytes: Buffer.byteLength(raw), rawBodyBase64: Buffer.from(raw).toString('base64') },
                verified: { verifier: 'capabilityUrl_v1' } })).toMatchObject({ disposition: 'accepted' });
            await new Promise<void>(resolve => setImmediate(resolve));
        };
        const abort = new AbortController();
        const started = new Promise<void>(resolve => f.onSourceReport(resolve));
        const observing = runCheckpointedPluginEventObserverV1({ context: { ...f.context, signal: abort.signal },
            source: f.adapter, now: f.now, sleep: async delay => { f.clock(f.now() + delay); } });
        try {
            await Promise.race([started, observing]);
            await deliver('down', 200); await deliver('down', 200);
            expect(f.admissions).toHaveLength(0);
            await deliver('down', 300);
            expect(f.admissions).toHaveLength(1);
            await publish({ caller: materialization, definition: noticeDefinition, admitted: true, signal: new AbortController().signal,
                observation: f.admissions[0]! });
            expect([...artifacts.rows.values()].map(row => decodePlainArtifactStoredContent(String(row.header))))
                .toEqual([expect.objectContaining({ healthPhase: 'open', source: expect.objectContaining({ subject: expect.objectContaining({
                    kind: 'domain', environmentId: environment.environment.id, domainId: 'shop-domain', condition: 'domain_probe_failed' }) }) })]);
            f.failCheckpointOnce();
            await deliver('up', 400);
            const reports = f.context.services.actions.execute;
            expect(vi.mocked(reports).mock.calls.map(([, input]) => input))
                .toContainEqual(expect.objectContaining({ state: 'backingOff', code: 'plugin_account_storage_unavailable' }));
            expect(f.admissions).toHaveLength(2);
            await publish({ caller: materialization, definition: noticeDefinition, admitted: true, signal: new AbortController().signal,
                observation: f.admissions[1]! });
            const headers = [...artifacts.rows.values()].map(row => decodePlainArtifactStoredContent(String(row.header)));
            expect(headers).toEqual([expect.objectContaining({ healthPhase: 'recovered' })]);
            expect(JSON.stringify(headers)).not.toContain('private provider body');
            expect(JSON.stringify(headers)).not.toContain('forged-environment');
        } finally { abort.abort(); await observing; await kit.dispose(); }
    });
    it('counts distinct monitor receipts once and wakes the same observer without an idle timer', async () => {
        const endpoint = 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA';
        const mapped = { ...source, checks: [{ ...source.checks[0]!, kind: { pluginId: materialization.pluginId, localId: 'uptime-kuma' },
            config: { monitorId: '7', webhookEndpointId: endpoint, observingSince: 0 } }] };
        const f = fixture(mapped, ['health-check-failed', 'health-check-recovered']);
        let observation = result('down', 1000);
        f.read.mockImplementation(async () => [{ checkId: 'http', result: observation }]);
        const subscription = f.adapter.subscribeWake?.(async () => {});
        const hint = { sourceInstanceId: definition.sourceInstanceId, checkId: 'http', webhookEndpointId: endpoint };
        try {
            await f.cycleWithExternalWake();
            f.clock(100_000); await f.cycleWithExternalWake();
            expect(f.read).toHaveBeenCalledTimes(1);
            await f.monitor(hint); await f.cycleWithExternalWake();
            expect(f.admissions).toHaveLength(0);
            observation = result('down', 2000);
            await f.monitor(hint); await f.cycleWithExternalWake();
            expect(f.admissions).toHaveLength(1);
            observation = result('up', 3000);
            await f.monitor({ ...hint, webhookEndpointId: 'wh_ep_BBBBBBBBBBBBBBBBBBBBBA' }); await f.cycleWithExternalWake();
            expect(f.admissions).toHaveLength(1);
            await f.monitor(hint); await f.cycleWithExternalWake();
            expect(f.admissions).toHaveLength(2);
            expect(f.admissions[1]?.payload).toMatchObject({ transition: 'recovered', observedAt: 3000 });
        } finally { subscription?.dispose(); }
    });
    it('keeps the newest results inside the actual Account KV byte capacity without losing uptime or failure state', async () => {
        const f = fixture();
        f.clock(86_400_000); await f.cycle();
        const [key, entry] = [...f.rows][0]!;
        if (!entry || !('value' in entry) || !entry.value || typeof entry.value !== 'object' || Array.isArray(entry.value)) throw Error('Expected checkpoint');
        const value = entry.value;
        const current = healthResultProjectionSchema.parse(value.current);
        const check = current.checks[0]!;
        const samples: HealthCheckResultV1[] = [];
        const checkpoint = () => ({ ...value, current: { ...current, checks: [{ ...check, recentResults: samples,
            recentResultsCoverage: 'complete' as const }] } });
        const bytes = (candidate: unknown) => new TextEncoder().encode(JSON.stringify(candidate)).byteLength;
        while (bytes(checkpoint()) <= PLUGIN_ACCOUNT_STORAGE_LIMITS_V1.maximumValueEncodedBytes) {
            samples.unshift(result('down', f.now() - samples.length));
        }
        samples.shift();
        f.rows.set(key, { version: entry.version + 1, value: checkpoint() });
        f.tick('down'); await f.cycle();
        expect(f.errors).toEqual([]);
        const retained = f.writes.at(-1)!;
        expect(bytes(retained)).toBeLessThanOrEqual(PLUGIN_ACCOUNT_STORAGE_LIMITS_V1.maximumValueEncodedBytes);
        if (!retained || typeof retained !== 'object' || Array.isArray(retained)) throw Error('Expected checkpoint');
        const actual = healthResultProjectionSchema.parse(retained.current).checks[0]!;
        expect(actual).toMatchObject({ result: { observedAt: f.now() }, failureStreak: 2, failingSince: 86_400_000,
            recentResultsCoverage: 'partial', history: { days: [{ down: 2 }] } });
        expect(actual.recentResults?.at(-1)?.observedAt).toBe(f.now());
        expect(f.read).toHaveBeenCalledTimes(2);
    });
    it('reads the last completed Environment check without writing the same retained observation', async () => {
        const environmentId = 'bakery-production';
        const healthSource = { ...source, subject: { kind: 'environment' as const, environmentId } };
        const enrolled = { ...definition, sourceConfig: healthSource, sourceInstanceId: createHealthCheckSourceInstanceIdV1(healthSource.subject) };
        const f = fixture(healthSource, ['health-status'], enrolled.triggerRevision, enrolled);
        f.read.mockImplementation(async () => [{ checkId: 'http', result: result('up', 1000) }]);
        await f.cycle();
        const writes = f.writes.length;
        f.clock(2000);
        await f.cycle();
        expect(f.errors).toEqual([]);
        expect(f.read).toHaveBeenCalledTimes(2);
        expect(f.writes).toHaveLength(writes);
        const request = { environmentId, definitions: [{ ...enrolled, enabled: true, checks: healthSource.checks }] };
        const signal = f.context.signal;
        expect((await readSavedEnvironmentHealthResults(f.kv, request, signal)).items[0]?.retained?.result.observedAt).toBe(1000);
        expect((await readSavedEnvironmentHealthResults(f.kv, { ...request,
            readLastCheckedAt: f.adapter.readLastCheckedAt,
        }, signal)).items[0]?.retained?.result.observedAt).toBe(2000);
    });

    it('re-adopts a legacy result without inventing missing history or rewriting its checkpoint', async () => {
        const f = fixture();
        await f.cycle();
        const [key, entry] = [...f.rows][0]!;
        if (!entry || !('value' in entry) || !entry.value || typeof entry.value !== 'object' || Array.isArray(entry.value)) throw Error('Expected checkpoint');
        const current = healthResultProjectionSchema.parse(entry.value.current);
        f.rows.set(key, { version: entry.version, value: { ...entry.value, current: { ...current,
            checks: current.checks.map(({ checkId, result }) => ({ checkId, result })),
        } } });
        const writes = f.writes.length;
        await f.cycle(createHealthCheckSourceAdapter(f.now));
        expect(f.read).toHaveBeenCalledTimes(2);
        expect(f.errors).toEqual([]);
        expect(f.writes).toHaveLength(writes);
    });
    it('retains thirty UTC days of sample uptime through equal results, missing days and restart without extra probes', async () => {
        const day = 86_400_000;
        const f = fixture();
        const current = () => {
            const row = f.writes.at(-1);
            if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Expected checkpoint');
            return healthResultProjectionSchema.parse(row.current).checks[0]!;
        };
        f.clock(day); await f.cycle();
        expect(f.writes.at(-1)).toMatchObject({ source: {
            sourceInstanceId: definition.sourceInstanceId, subject: source.subject,
        } });
        expect(current()).toMatchObject({ history: { uptimePercent: 0,
            days: [{ dayStartAt: day, up: 0, down: 1, degraded: 0, unknown: 0 }] } });
        expect(current()).toMatchObject({ recentResults: [{ status: 'down', observedAt: day }],
            failingSince: day, failureStreak: 1 });
        const writes = f.writes.length;
        await f.cycle();
        expect(f.writes).toHaveLength(writes);
        expect(f.read).toHaveBeenCalledTimes(1);
        f.tick('up'); await f.cycle();
        expect(current()).toMatchObject({ failingSince: null, failureStreak: 0 });
        f.tick('degraded'); await f.cycle();
        expect(current()).toMatchObject({ failingSince: f.now(), failureStreak: 1 });
        f.tick('unknown'); await f.cycle();
        expect(current()).toMatchObject({ failingSince: null, failureStreak: 0 });
        expect(current()).toMatchObject({ history: { uptimePercent: 100 / 3,
            days: [{ up: 1, down: 1, degraded: 1, unknown: 1 }] } });
        // Gaps remain unobserved; no invented up/down duration. Re-adoption of
        // the same result must not count the sample again.
        const priorWrites = f.writes.length;
        await f.cycle(createHealthCheckSourceAdapter(f.now));
        expect(f.writes).toHaveLength(priorWrites);
        for (let date = 2; date <= 31; date++) {
            f.clock(date * day); f.tick('up');
            await f.cycle(createHealthCheckSourceAdapter(f.now));
        }
        expect(current().history?.days).toHaveLength(30);
        expect(current().history?.days[0]?.dayStartAt).toBe(2 * day);
        expect(current().history?.uptimePercent).toBe(100);
        expect(current()).toMatchObject({ recentResults: expect.not.arrayContaining([
            expect.objectContaining({ observedAt: day }),
        ]) });
        expect(healthResultProjectionAt({ v: 1, members: [], checks: [current()] }, 65 * day).checks[0]?.history)
            .toMatchObject({ days: [], uptimePercent: null });
        f.clock(65 * day); f.tick('unknown'); await f.cycle();
        expect(current().history).toMatchObject({ uptimePercent: null,
            days: [{ dayStartAt: 65 * day, unknown: 1 }] });
        expect(current().history?.days).toHaveLength(1);
        expect(f.read).toHaveBeenCalledTimes(36);
        expect(f.errors).toEqual([]);
    });

    it('selects failed and recovered Events from one saved observer without evidence or duplicate failure runs', async () => {
        const f = fixture(source, ['health-check-failed', 'health-check-recovered']);
        await f.cycle(); f.tick('down'); await f.cycle();
        expect(f.errors).toEqual([]);
        expect(f.admissions).toHaveLength(1);
        expect(f.admissions[0]).toMatchObject({ eventRef: { localId: 'health-check-failed' }, payload: {
            sourceInstanceId: definition.sourceInstanceId, subject: source.subject, checkId: 'http',
            transition: 'failed', observedAt: 2000,
        } });
        expect(f.admissions[0]?.payload).not.toHaveProperty('result');
        f.tick('degraded'); await f.cycle(); f.tick('degraded'); await f.cycle();
        expect(f.admissions).toHaveLength(1);
        f.tick('up'); await f.cycle();
        expect(f.admissions).toHaveLength(2);
        expect(f.admissions[1]).toMatchObject({ eventRef: { localId: 'health-check-recovered' }, payload: { transition: 'recovered' } });
        expect(f.read).toHaveBeenCalledTimes(5);
        await f.cycle(createHealthCheckSourceAdapter(f.now));
        expect(f.admissions).toHaveLength(2);
        expect(JSON.stringify(f.admissions)).not.toContain('http_status');
    });

    it.each(['http', 'certificate', 'tcp', 'dns', 'heartbeat'])('reaches the saved-selector %s producer through the registered manual Action', async (kind) => {
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin,
            services: { healthChecks: { read: async () => [{ checkId: kind, result: result('up', 1000) }] } } });
        try {
            const result = await kit.invokeAction(`health/${kind}`, {
                sourceInstanceId: 'health:service:machine-a:service-a', checkId: kind,
            });
            expect(HealthCheckResultV1Schema.parse(result).status).toBe('up');
        } finally {
            await kit.dispose();
        }
    });

    it('admits only threshold transitions and keeps equal ticks, unknown and absent assignment silent', async () => {
        const f = fixture();
        await f.cycle();
        await f.cycle();
        expect(f.read).toHaveBeenCalledTimes(1);
        expect(f.admissions).toHaveLength(0);
        f.tick('unknown'); await f.cycle();
        f.tick('down'); await f.cycle();
        expect(f.admissions).toHaveLength(0);
        f.tick('down'); await f.cycle();
        expect(f.errors).toEqual([]);
        expect(f.admissions).toHaveLength(1);
        const written = f.writes.length;
        for (let index = 0; index < 10; index++) { f.tick('down'); await f.cycle(); }
        expect(f.admissions).toHaveLength(1);
        expect(f.writes).toHaveLength(written + 10);
        f.tick('up'); await f.cycle();
        expect(f.admissions).toHaveLength(2);
        expect(f.admissions[1]?.payload).toMatchObject({ transition: 'recovered' });
        expect(JSON.stringify(f.admissions)).not.toContain('private-path');
        const reads = f.read.mock.calls.length;
        await f.cycle(undefined, { ...f.context, materialization: { ...materialization, machineId: 'other' } });
        f.remove(); await f.cycle();
        expect(f.read).toHaveBeenCalledTimes(reads);
    });

    it('refreshes current health while replaying the original pending Event after reload', async () => {
        const f = fixture();
        let status: HealthCheckResultV1['status'] = 'down';
        let vantage: 'outside' | 'sameMachine' = 'outside';
        f.read.mockImplementation(async () => [{ checkId: 'http', result: {
            ...result(status, f.now()), cause: { kind: 'http', observerMachineId: materialization.machineId, vantage },
        } }]);
        await f.cycle(); f.tick('down'); f.safe(false); await f.cycle();
        const first = f.admissions[0];
        expect(first?.payload).toMatchObject({ transition: 'failed', vantage: 'outside' });
        const reads = f.read.mock.calls.length;
        status = 'up';
        vantage = 'sameMachine';
        f.tick('up'); f.safe(true);
        const reloaded = createHealthCheckSourceAdapter(f.now);
        await f.cycle(reloaded);
        expect(f.read).toHaveBeenCalledTimes(reads + 1);
        expect(f.admissions[1]).toMatchObject({ occurrenceId: first?.occurrenceId,
            occurredAt: first?.occurredAt, payload: first?.payload });
        expect(f.writes.at(-1)).not.toHaveProperty('pending');
        f.tick('up'); await f.cycle(reloaded);
        expect(f.admissions).toHaveLength(3);
        expect(f.admissions[2]?.payload).toMatchObject({ transition: 'recovered', vantage: 'sameMachine' });
    });

    it('discards an incomplete live failure streak when its watcher assignment is withdrawn', async () => {
        const f = fixture();
        await f.cycle();
        f.assign('other'); f.tick('down'); await f.cycle(); await f.retire();
        expect(f.read).toHaveBeenCalledTimes(1);
        f.assign(materialization.machineId); f.tick('down'); await f.cycle();
        expect(f.errors).toEqual([]);
        expect(f.admissions).toHaveLength(0);
        f.tick('down'); await f.cycle();
        expect(f.admissions).toHaveLength(1);
    });

    it.each([1, 3])('keeps first-ping and settled late checks quiet with threshold %i, using matching receipts and the exact age deadline', async (threshold) => {
        const f = fixture({ ...source, checks: [{ ...source.checks[0]!, checkId: 'heartbeat',
            kind: { pluginId: materialization.pluginId, localId: 'heartbeat' }, consecutiveFailuresBeforeAlerting: threshold,
            config: { webhookEndpointId: 'endpoint', graceMs: 200 } }] });
        let nextEligibleAt: number | null = null;
        let state: HealthCheckResultV1['status'] = 'unknown';
        f.read.mockImplementation(async () => [{ checkId: 'heartbeat', result: result(state, f.now()), nextEligibleAt }]);
        await f.cycle();
        for (let index = 0; index < 10; index++) { f.tick('unknown'); await f.cycle(); }
        expect(f.read).toHaveBeenCalledTimes(1);
        expect(f.admissions).toHaveLength(0);
        // The first unknown result is retained once; settled idle ticks publish nothing.
        expect(f.writes).toHaveLength(1);
        const wake = vi.fn(async () => {});
        const subscription = f.adapter.subscribeWake!(wake);
        try {
            const receipt = { sourceInstanceId: definition.sourceInstanceId, checkId: 'heartbeat',
                webhookEndpointId: 'endpoint', lastAcceptedAt: f.now() };
            await f.heartbeat({ ...receipt, checkId: 'another-check' });
            expect(wake).not.toHaveBeenCalled();
            state = 'up'; nextEligibleAt = f.now() + 1201;
            await f.heartbeat(receipt); await f.cycle();
            expect(wake).toHaveBeenCalledWith(definition.sourceInstanceId);
            expect(f.read).toHaveBeenCalledTimes(2);
            f.clock(nextEligibleAt - 1); await f.cycle();
            expect(f.read).toHaveBeenCalledTimes(2);
            f.clock(nextEligibleAt); state = 'down'; nextEligibleAt += 1000; await f.cycle();
            expect(f.read).toHaveBeenCalledTimes(3);
            for (let failure = 1; failure < threshold; failure++) {
                expect(f.admissions).toHaveLength(0);
                f.clock(nextEligibleAt); nextEligibleAt += 1000; await f.cycle();
            }
            expect(f.admissions).toHaveLength(1);
            for (let tick = 0; tick < 10; tick++) { f.clock(nextEligibleAt); nextEligibleAt += 1000; await f.cycle(); }
            expect(f.read).toHaveBeenCalledTimes(2 + threshold);
            expect(f.admissions).toHaveLength(1);
            expect(f.errors).toEqual([]);
        } finally { subscription.dispose(); }
    });

    it('retries the same late heartbeat alert after a temporary Home refusal without a new ping', async () => {
        const f = fixture({ ...source, checks: [{ ...source.checks[0]!, checkId: 'heartbeat',
            kind: { pluginId: materialization.pluginId, localId: 'heartbeat' }, consecutiveFailuresBeforeAlerting: 1,
            config: { webhookEndpointId: 'endpoint', graceMs: 200 } }] });
        const lastAcceptedAt = f.now();
        f.read.mockImplementation(async () => [{ checkId: 'heartbeat', ...readHeartbeatHealthCheckV1({
            observer: { machineId: materialization.machineId, installationId: 'installation' }, vantage: 'outside',
            periodMs: 1000, graceMs: 200, lastAcceptedAt }, f.now()) }]);
        await f.cycle();
        f.clock(lastAcceptedAt + 1201);
        f.refuseOnce();
        const abort = new AbortController();
        const running = runCheckpointedPluginEventObserverV1({ context: { ...f.context, signal: abort.signal },
            source: f.adapter, now: f.now, sleep: async delay => { f.clock(f.now() + delay); } });
        try {
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(f.admissions).toHaveLength(2);
            expect(f.admissions[1]?.occurrenceId).toBe(f.admissions[0]?.occurrenceId);
        } finally {
            abort.abort();
            await running;
        }
    });

    it('re-reads a missed first receipt on reconnect while unrelated catalog invalidation stays quiet', async () => {
        const healthSource: HealthCheckSourceConfigV1 = { ...source, checks: [{ ...source.checks[0]!, checkId: 'heartbeat',
            kind: { pluginId: materialization.pluginId, localId: 'heartbeat' }, consecutiveFailuresBeforeAlerting: 1,
            config: { webhookEndpointId: 'endpoint', graceMs: 200 } }] };
        const f = fixture(healthSource);
        let acceptedAt: number | null = null;
        f.read.mockImplementation(async () => [{ checkId: 'heartbeat', ...readHeartbeatHealthCheckV1({
            observer: { machineId: materialization.machineId, installationId: 'installation' }, vantage: 'outside',
            periodMs: 1000, graceMs: 200, lastAcceptedAt: acceptedAt }, f.now()) }]);
        let observed!: () => void;
        const initialObservation = new Promise<void>(resolve => { observed = resolve; });
        // The SDK reports this public source status after committing its next
        // eligibility. Equal later statuses are intentionally not republished.
        f.onSourceReport(observed);
        const abort = new AbortController();
        const running = runCheckpointedPluginEventObserverV1({ context: { ...f.context, signal: abort.signal },
            source: f.adapter, now: f.now });
        try {
            await initialObservation;
            expect(f.read).toHaveBeenCalledTimes(1);
            await f.invalidate({});
            // All fixture host transports resolve immediately. Yield a turn so
            // the quiet catalog cycle settles without requiring a status write.
            await new Promise<void>(resolve => { setImmediate(resolve); });
            expect(f.read).toHaveBeenCalledTimes(1);
            // The first accepted ping arrived while this socket was disconnected;
            // reconnect carries the producer's reason, without replaying a ping.
            acceptedAt = f.now();
            // The authenticated provider wake settles after its finite cycle.
            await f.invalidate({ reason: 'reconnect' });
            expect(f.read).toHaveBeenCalledTimes(2);
            expect(f.admissions).toHaveLength(0);
        } finally {
            abort.abort();
            await running;
        }
    });

    it('keeps a receipt wake that arrives while its previous finite read is still in flight', async () => {
        const f = fixture({ ...source, checks: [{ ...source.checks[0]!, checkId: 'heartbeat',
            kind: { pluginId: materialization.pluginId, localId: 'heartbeat' }, consecutiveFailuresBeforeAlerting: 1,
            config: { webhookEndpointId: 'endpoint', graceMs: 200 } }] });
        const observation = (lastAcceptedAt: number | null) => ({ checkId: 'heartbeat', ...readHeartbeatHealthCheckV1({
            observer: { machineId: materialization.machineId, installationId: 'installation' }, vantage: 'outside',
            periodMs: 1000, graceMs: 200, lastAcceptedAt }, f.now()) });
        let release!: (results: Awaited<ReturnType<typeof f.read>>) => void;
        let started!: () => void;
        const reading = new Promise<void>(resolve => { started = resolve; });
        f.read.mockImplementation(async () => [observation(f.now())]);
        f.read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; started(); }));
        const abort = new AbortController();
        const running = runCheckpointedPluginEventObserverV1({ context: { ...f.context, signal: abort.signal }, source: f.adapter, now: f.now });
        try {
            await reading;
            const delivered = f.heartbeat({ sourceInstanceId: definition.sourceInstanceId, checkId: 'heartbeat',
                webhookEndpointId: 'endpoint', lastAcceptedAt: f.now() });
            release([observation(null)]);
            await delivered;
            expect(f.read).toHaveBeenCalledTimes(2);
            expect(f.admissions).toHaveLength(0);
        } finally { abort.abort(); await running; }
    });

    it('parks a producer-declared terminal endpoint refusal, then observes a changed saved endpoint', async () => {
        const healthSource: HealthCheckSourceConfigV1 = { ...source, checks: [{ ...source.checks[0]!, checkId: 'heartbeat',
            kind: { pluginId: materialization.pluginId, localId: 'heartbeat' }, consecutiveFailuresBeforeAlerting: 1,
            config: { webhookEndpointId: 'endpoint', graceMs: 200 } }] };
        const f = fixture(healthSource);
        f.read.mockRejectedValueOnce(new PluginError({ code: 'endpoint_unavailable', retryable: false }));
        f.read.mockImplementation(async () => [{ checkId: 'heartbeat', ...readHeartbeatHealthCheckV1({
            observer: { machineId: materialization.machineId, installationId: 'installation' }, vantage: 'outside',
            periodMs: 1000, graceMs: 200, lastAcceptedAt: f.now() }, f.now()) }]);
        let report!: () => void;
        let reported = new Promise<void>(resolve => { report = resolve; });
        f.onSourceReport(() => report());
        const abort = new AbortController();
        const sleep = vi.fn(async (_delay: number, signal: AbortSignal) => new Promise<void>(resolve => {
            signal.addEventListener('abort', () => resolve(), { once: true });
        }));
        const running = runCheckpointedPluginEventObserverV1({ context: { ...f.context, signal: abort.signal }, source: f.adapter, now: f.now, sleep });
        try {
            await reported;
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(sleep).not.toHaveBeenCalled();
            f.clock(f.now() + 10_000);
            expect(f.read).toHaveBeenCalledTimes(1);
            reported = new Promise<void>(resolve => { report = resolve; });
            f.configure({ ...healthSource, checks: [{ ...healthSource.checks[0]!, config: { webhookEndpointId: 'replacement', graceMs: 200 } }] });
            await f.invalidate({}); await reported;
            expect(f.read).toHaveBeenCalledTimes(2);
            expect(f.admissions).toHaveLength(0);
            expect(f.adapter.retryAt({ error: new Error('native transport unavailable'), now: f.now(),
                definition: { ...definition, sourceConfig: healthSource } })).toBe(f.now() + 1000);
        } finally { abort.abort(); await running; }
    });
});


it('retains current results before alert admission and only publishes semantic changes', async () => {
    const f = fixture();
    await f.cycle();
    expect(f.writes.at(-1)).toMatchObject({ current: { members: [{ automationId: definition.automationId,
        triggerId: 'health-trigger-0', triggerRevision: 1, sourceSelectorId: definition.sourceSelectorId }],
        checks: [{ checkId: 'http', result: { status: 'down', observedAt: 1000 } }] } });
    const afterFirst = f.writes.length;
    f.tick('down'); await f.cycle();
    // A second failure crosses the alert threshold. Each new sample also
    // advances the retained uptime counts (owner decision 3, 2026-11-13).
    const afterAdmission = f.writes.length;
    expect(afterAdmission).toBeGreaterThanOrEqual(afterFirst);
    f.tick('down'); await f.cycle();
    expect(f.writes).toHaveLength(afterAdmission + 1);
    f.tick('unknown'); await f.cycle();
    expect(f.writes).toHaveLength(afterAdmission + 2);
    expect(f.writes.at(-1)).toMatchObject({ current: { checks: [{ checkId: 'http', result: { status: 'unknown' } }] } });
});


it('publishes changed individual checks while the aggregate remains failing', async () => {
    const multiple = { ...source, checks: [source.checks[0]!, { ...source.checks[0]!, checkId: 'tcp' }] };
    const f = fixture(multiple);
    f.read.mockImplementation(async () => [{ checkId: 'http', result: result('down', 1000) }, { checkId: 'tcp', result: result('up', 1000) }]);
    await f.cycle();
    f.tick('down');
    f.read.mockImplementation(async () => [{ checkId: 'http', result: result('up', 2000) }, { checkId: 'tcp', result: result('down', 2000) }]);
    await f.cycle();
    expect(f.errors).toEqual([]);
    expect(f.writes.at(-1)).toMatchObject({ current: { checks: [
        { checkId: 'http', result: { status: 'up', observedAt: 2000 } },
        { checkId: 'tcp', result: { status: 'down', observedAt: 2000 } },
    ] } });
});
