import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { readMachineActionRpcResult } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { readSavedBuiltinHealthCheckAction } from '../../../../../packages/plugins/machine-services/src/actionIds';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { Resolver } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { createPluginInvocationLifetime } from '@/plugins/runtime/invocation/lifetime';
import { describe, expect, it, vi } from 'vitest';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { ActionApprovalRequestCreatedResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import type { HealthCheckSourceConfigV1, JsonValue } from '@happier-dev/plugin-sdk';
import type { AccountKvEntry, AccountKvService } from '@happier-dev/plugin-sdk/storage';
import { runCheckpointedPluginEventObserverV1, type BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { AutomationEventAdmitInputV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { createHealthCheckSourceAdapter } from '../../../../../packages/plugins/machine-services/src/healthObserver';
import { MachineServicesDetailResultV1Schema, sealAutomationTriggerDefinitionStoredEnvelopeV1,
    createActionExecutor, type AutomationEventStoredDefinitionProjectionV1 } from '@happier-dev/protocol';
import { createAutomationEventAdoptedDefinitionSetHostV1 } from '@/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import { createSavedHealthChecksHost, type SavedMachineServiceHealthResult } from './savedHealthChecks';
import { publishSavedServiceHealthResult } from './publishServiceHealth';
import { readAdoptedHealthCheckBatch } from './readAdoptedHealthCheckBatch';
import { createCurrentDomainEdgeObservation } from './currentDomainEdgeObservation';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readOwnedNoticeArtifactV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { createMachineServiceRowProjection } from '@/daemon/local/services/launch/machineServiceRowProjection';
import { attachDeploymentServiceHealthNotices } from '../deploymentServiceHealthNotices';
import { observeNativeWorkload } from './readNativeWorkload';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createPluginHttpService } from '@/plugins/runtime/fetch/service';
import { createGlobalFetchRuntime } from '@/plugins/runtime/fetch/globalFetchRuntime';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { createPluginInvocationActionsService, type InvokeContributedAction } from '@/plugins/runtime/invocation/services/actions';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createDaemonDeploymentActionDeps } from '@/deployments/createDaemonDeploymentActionDeps';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createDeploymentSocketHome } from '../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { auth } from '../../../../server/sources/app/auth/auth';
import { createProjectSourceInTx } from '../../../../server/sources/app/projects/sources/projectSourceService';
import { makeShareEligibleForTest } from '../../../../server/sources/testkit/shareEligibility.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { monitorDefinitions } from '../../../../../packages/plugins/machine-services/src/monitorDefinitions';

import { createHostContributedActionInvoker } from '@/plugins/runtime/invocation/actions/hostContributedActionInvoker';
import { createTargetActionInvocationRegistry, type TargetActionInvocationRegistration } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createPluginInvocationServicesFactory, createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { databaseActionLocalIdV1, TELEMETRY_COSTS_READ_ACTION_ID_V1, TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1, TELEMETRY_KEY_FLOW_HEALTH_KIND_V1, TELEMETRY_METRICS_READ_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { manifest as telemetryManifest } from '../../../../../packages/plugins/telemetry/src/index';
import { telemetryHealthActions } from '../../../../../packages/plugins/telemetry/src/health';
import { keyFlowConfigSchema } from '../../../../../packages/plugins/telemetry/src/healthSchemas';
import { localCaptureBackground } from '../../../../../packages/plugins/telemetry/src/background';
import { readCaptureCostWindow } from '../../../../../packages/plugins/telemetry/src/costs';
import { captureMigrations } from '../../../../../packages/plugins/telemetry/src/store/capture';
import { createCaptureSqliteFixture } from '../../../../../packages/plugins/telemetry/src/testing/sqlite';

async function adopted(sourceConfig: HealthCheckSourceConfigV1, observerMachineId = 'subject') {
    const caller = { pluginId: 'happier.machine.services', machineId: observerMachineId, materializationId: 'installed' };
    const abort = new AbortController();
    const invocationAbort = new AbortController();
    const eventRef = { pluginId: caller.pluginId, localId: 'health-status' };
    const binding = { v: 1 as const, automationId: 'automation', triggerId: 'trigger', triggerRevision: 1,
        triggerKind: 'pluginEvent' as const, eventRef, sourceSelectorId: '11111111-1111-4111-8111-111111111111' };
    const storedFor = (sourceConfig: HealthCheckSourceConfigV1): AutomationEventStoredDefinitionProjectionV1 => ({
        automationId: binding.automationId, triggerId: binding.triggerId, triggerRevision: 1, eventRef,
        sourceSelectorId: binding.sourceSelectorId, sourceContractVersion: 1,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller }, payloadSchema: { type: 'object' },
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
            definition: { v: 1, sourceInstanceId: 'health:subject', sourceConfig, displayLabel: 'Service checks',
                filter: null, maximumObservationAgeMs: null } }),
    });
    const sourceCustody = { kind: 'managed' as const, immutableGenerationId: 'generation', installSource: 'archive' as const };
    const readStoredDefinitions = vi.fn(async () => ({ kind: 'page', revision: '1', definitions: [storedFor(sourceConfig)], nextCursor: null,
        eventDeclarationRelease: { release: { pluginId: caller.pluginId, version: '0.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}` } }));
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
        credentials: { token: 'fixture-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
        caller, occurrenceId: 'occurrence', sourceCustody, transport: { kind: 'checkpointedPull' }, occurrenceSignal: abort.signal,
        isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true, revalidateCallerOccurrence: async () => true,
        resolveAccountEncryptionCurrentness: async () => ({ mode: 'plain', version: 1, signingKeyFingerprint: 'aemk1_signing',
            contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } }),
        resolveAccountEncryptionMaterial: async () => null,
        readStoredDefinitions,
    });
    expect(await owner.refresh()).toEqual({ kind: 'adopted', revision: '1' });
    const seed: PluginInvocationServicesSeed = { plugin: { id: caller.pluginId, version: '0.0.0' },
        contribution: { id: 'health-observer', qualifiedId: `${caller.pluginId}/backgroundServices/health-observer` },
        occurrenceId: 'occurrence', sourceCustody, correlationId: 'correlation', surface: 'background', signal: invocationAbort.signal,
        retirementSignal: abort.signal,
        resolveCurrentPluginMaterializationRef: () => caller, isOccurrenceCurrent: () => true };
    return { seed, owner, abort, invocationAbort, readStoredDefinitions, storedFor, observer: { machineId: observerMachineId, installationId: 'installation' } };
}

const definition = (kind: string, config: HealthCheckSourceConfigV1['checks'][number]['config']) => ({
    checkId: kind, kind: { pluginId: 'happier.machine.services', localId: kind }, binding: { kind: 'healthCheck' as const },
    config, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1,
});

describe('saved source finite native producer binding', () => {
    it('runs the signed-in saved Check on the admitted Machine without re-entering service RPC admission', async () => {
        const machineId = 'subject';
        const serviceId = 'service';
        const serverId = 'server';
        const serverHttpBaseUrl = 'https://home.example.test';
        const accountId = 'owner';
        const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
        const check = definition('http', { endpoint: 'https://example.test/health', expectStatus: 503 });
        const f = await adopted({ v: 1, subject: { kind: 'machineService', machineId, serviceId }, checks: [check] });
        const action = readSavedBuiltinHealthCheckAction(check.kind);
        if (!action) throw new Error('Expected the declared HTTP health Action');
        const rootInput = { action, input: { sourceInstanceId: 'health:subject', checkId: check.checkId } };
        const target = { kind: 'machine' as const, machineId };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admission',
            binding: { accountId, custodianAccountId: accountId, actionId: ACTION_INVOKE_ACTION_ID_V1,
                accountEncryptionMode: 'plain', authentication: { kind: 'account', tokenEpoch: 1 },
                machineId, installationId: f.observer.installationId, serverIdentityId: serverId, target,
                requestId: 'saved-check-request', requestEnvelopeDigest: 'a'.repeat(43) } });
        const isCurrent = async () => true;
        // Home fixture supplies the already-opened private Account projections.
        // The receiving Machine's signed-effect admission below remains real.
        const admitted = { ...authorization, requesterAccountProjection: {
            serverId, accountId, accountEncryptionMode: 'plain' as const, isCurrent, readArtifact: async () => null,
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: size => new Uint8Array(size) }),
        }, requesterHttpProjection: { serverId, serverIdentityId: serverId, accountId, serverHttpBaseUrl,
            isCurrent, createRequestHeaders: async () => null } };
        const detail = MachineServicesDetailResultV1Schema.parse({ kind: 'service', service: {
            serviceId, name: 'Watched service', authority: 'machine', lifecyclePurpose: 'deployment',
            generation: 'generation', state: 'running', watchId: serviceId, watchRevision: '1',
            native: { phase: 'running', readiness: 'not_reported' },
            nativeInstance: { adapter: { pluginId: f.seed.plugin.id, localId: 'systemd' }, nativeResourceId: 'example.service' },
            capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false },
        } });
        const readNativeService = vi.fn(async () => detail);
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId,
            encryptionMode: 'plain', logger: () => {}, authorizeRequest: async () => ({ ok: true }) });
        rpc.registerHandler(RPC_METHODS.MACHINES_SERVICE_DETAIL, readNativeService);
        let signedServiceRelays = 0;
        const registryExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            machineServiceAction: async ({ input, context }) => {
                if (!context.externalActionExecutionAuthorization) return readNativeService();
                signedServiceRelays++;
                // The fake Home just conveys the exact outer proof as the live relay did.
                return readMachineActionRpcResult(await rpc.handleRequest({
                    method: `${machineId}:${RPC_METHODS.MACHINES_SERVICE_DETAIL}`, params: input, requestId: 'detail-relay',
                    callerAuthority: 'present_user', callerInputAuthorization: authorization,
                    machineAdmission: { machineId, installationId: f.observer.installationId,
                        actorAccountId: accountId, custodianAccountId: accountId, role: 'manage', encryptionMode: 'plain' },
                }, undefined, 'authenticated_home_socket'));
            } });
        const request = vi.fn<HttpService['requestStream']>(async ({ url }) => ({
            status: 200, finalUrl: url, headers: {}, chunks: (async function* () {})(), dispose: async () => {},
        }));
        const http = createPluginHttpFixture({
            requestStream: request, request: async () => { throw new Error('Unexpected buffered probe'); },
        });
        const report = vi.fn();
        const healthHost = createSavedHealthChecksHost({ serverId, homeServerIdentityId: serverId,
            resolveAdoptedDefinitionSet: () => f.owner, readObserver: () => f.observer,
            openDomainArtifact: async () => null, onServiceResult: report });
        const executor = createActionExecutor({
            ...createCliActionDeps({ token: credentials.token, credentials, serverId, serverIdentityId: serverId, serverHttpBaseUrl,
                sessionId: 'global',
                machineActionDirectTargetTransport: { machineId, machineServiceAction: readNativeService,
                    invoke: async () => { throw new Error('Unexpected general Machine RPC'); } } }),
            async invokeContributedAction({ context }) {
                const seed = { ...f.seed, approvalContext: context, reviewedParentByPress: true,
                    reviewedParent: createHostReviewedChildPortV1({ actionId: ACTION_INVOKE_ACTION_ID_V1,
                        input: rootInput, context, reviewAdmitted: true }).parent };
                const actions = createPluginInvocationActionsService({ seed, actionExecutor: registryExecutor,
                    invokeContributedAction: async () => { throw new Error('Unexpected contributed child'); } });
                const service = healthHost.bind(seed, { actions, http });
                if (!service) throw new Error('Expected the saved health host');
                const [result] = await service.read({ sourceInstanceId: 'health:subject', checkIds: [check.checkId] });
                return { ok: true, result };
            },
        });
        const context = { serverId, runtimeAccountId: accountId, externalActionTarget: target, actionCaller: { kind: 'host' as const },
            authority: 'present_user' as const };
        const expected = { ok: true, result: { checkId: 'http', result: { status: 'down', cause: { httpStatus: 200 } } } };
        expect(await executor.execute(ACTION_INVOKE_ACTION_ID_V1, rootInput, { ...context, surface: 'cli' })).toMatchObject(expected);
        expect(request).toHaveBeenCalledTimes(1);
        const signed = await executor.execute(ACTION_INVOKE_ACTION_ID_V1, rootInput,
            { ...context, surface: 'ui', externalActionExecutionAuthorization: admitted });
        expect({ outcome: signed.ok ? 'observed' : signed.errorCode,
            phase: signed.ok ? undefined : signed.failureCause?.phase, requests: request.mock.calls.length,
            published: report.mock.calls.length, signedServiceRelays })
            .toEqual({ outcome: 'observed', phase: undefined, requests: 2, published: 2, signedServiceRelays: 0 });
        expect(signed).toMatchObject(expected);
        const differentAccount = await executor.execute(ACTION_INVOKE_ACTION_ID_V1, rootInput, {
            ...context, surface: 'ui', runtimeAccountId: 'another-account', externalActionExecutionAuthorization: admitted,
        });
        expect(differentAccount).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
        expect(request).toHaveBeenCalledTimes(2);
        expect(report).toHaveBeenCalledTimes(2);
    });

    it('enrolls a selected monitor handler and stores only its endpoint identity on the admitted mapping', async () => {
        const sourceConfig: HealthCheckSourceConfigV1 = { v: 1,
            subject: { kind: 'machineService', machineId: 'subject', serviceId: 'service' },
            checks: [definition('uptime-kuma', { monitorId: '7' })] };
        const f = await adopted(sourceConfig);
        const enroll = vi.fn(async () => ({ webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA' }));
        const service = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', resolveAdoptedDefinitionSet: () => f.owner,
            readObserver: () => f.observer, openDomainArtifact: async () => null, now: () => 400,
            readKinds: () => [{ pluginId: f.seed.plugin.id, id: 'uptime-kuma', title: 'Uptime Kuma',
                action: 'health/uptime-kuma', configSchema: monitorDefinitions['uptime-kuma'].configSchema.jsonSchema }],
            enrollHeartbeat: enroll,
        }).bind(f.seed, { actions: { execute: vi.fn() } as unknown as ActionsService, http: {} as HttpService })!;
        const request = { sourceInstanceId: 'health:subject', sourceConfig, heartbeatContributionId: 'health-heartbeat',
            capabilityWebhookContributions: { 'uptime-kuma': 'health-uptime-kuma' } };
        const saved = await service.setup(request);
        expect(saved.checks[0]?.config).toEqual({ monitorId: '7', webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', observingSince: 400 });
        expect(enroll).toHaveBeenCalledWith(expect.objectContaining({ checkId: 'uptime-kuma',
            heartbeatContributionId: 'health-uptime-kuma' }), expect.any(AbortSignal));
    });
    it('admits a source-local automatic investigation against the live Triage catalog when saving', async () => {
        const sourceConfig: HealthCheckSourceConfigV1 = { v: 1,
            subject: { kind: 'machineService', machineId: 'subject', serviceId: 'service' },
            checks: [definition('tcp', { host: '127.0.0.1', port: 80 })] };
        const f = await adopted(sourceConfig);
        let available = false;
        const execute = vi.fn(async () => ({ v: 1, kind: 'choices', defaultActionId: null,
            actions: available ? [{ label: 'Investigate production', selection: { configuredActionId: 'investigate-production',
                sessionChoice: { kind: 'configured' }, agentChoice: { kind: 'configured' }, delivery: 'configured' } }] : [] }));
        const service = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', resolveAdoptedDefinitionSet: () => f.owner,
            readObserver: () => f.observer, openDomainArtifact: async () => null,
        }).bind(f.seed, { actions: { execute } as unknown as ActionsService, http: {} as HttpService })!;
        await expect(service.setup({ sourceInstanceId: 'health:subject', sourceConfig,
            heartbeatContributionId: 'health-heartbeat' })).resolves.toEqual(sourceConfig);
        expect(execute).not.toHaveBeenCalled();
    });
    it.each([
        { controllerMachineId: 'app-machine', requester: 'environment-member' },
        { controllerMachineId: null, requester: null },
    ])('dispatches a contributed check from the saved observer with controller $controllerMachineId', async ({ controllerMachineId, requester }) => {
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: 'server', controllerMachineId });
        const kind = { pluginId: 'com.example.health', localId: 'external-health' };
        const sourceConfig: HealthCheckSourceConfigV1 = { v: 1,
            subject: { kind: 'environment', environmentId: environment.id },
            checks: [{ ...definition('external', { monitorId: 'service-a' }), kind }] };
        const f = await adopted(sourceConfig, 'observer');
        const observed = { status: 'up' as const, observedAt: 1000,
            evidence: { v: 1 as const, items: [{ source: { kind: 'alert' as const, label: 'External monitor' },
                author: { kind: 'process' as const }, text: 'Healthy' }] } };
        const configSchema = { type: 'object' as const, additionalProperties: false,
            properties: { monitorId: { type: 'string' as const } }, required: ['monitorId'] };
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', sourceAccountId: 'check-owner',
            resolveAdoptedDefinitionSet: (caller, occurrence) =>
                caller.pluginId === f.seed.plugin.id && occurrence === f.seed.occurrenceId ? f.owner : null,
            readObserver: () => f.observer, openDomainArtifact: async () => null,
            resolveSourceOwner: () => ({ caller: f.seed.resolveCurrentPluginMaterializationRef!()!, occurrenceId: f.seed.occurrenceId }),
            readKinds: () => [{ pluginId: kind.pluginId, id: kind.localId, title: 'External health', action: 'observe-health', configSchema }],
        });
        // Contributed Action transport is the external plugin boundary. Its
        // producer reads the real adopted source through the host-stamped caller.
        const actions = { execute: async () => ({ ok: true, environment, targetLinks: [] }) } as unknown as ActionsService;
        const http = {} as HttpService;
        const bindAdmittedActions: NonNullable<Parameters<typeof host.bind>[1]['bindAdmittedActions']> = admittedSavedHealthCheck => ({
            execute: async (action: unknown, value: unknown) => {
                expect(action).toEqual({ pluginId: kind.pluginId, localId: 'observe-health' });
                expect(value).toEqual({ sourceInstanceId: 'health:subject', checkId: 'external' });
                expect(admittedSavedHealthCheck.accountId).toBe(requester ?? 'check-owner');
                const producer = host.bind({ ...f.seed, plugin: { id: kind.pluginId, version: '1.0.0' },
                    approvalContext: { admittedSavedHealthCheck },
                    contribution: { id: 'observe-health', qualifiedId: `${kind.pluginId}/actions/observe-health` },
                    resolveCurrentPluginMaterializationRef: () => ({ pluginId: kind.pluginId,
                        machineId: 'observer', materializationId: 'external' }),
                    caller: { kind: 'plugin', pluginId: f.seed.plugin.id, occurrenceId: f.seed.occurrenceId,
                        contribution: f.seed.contribution, sourceCustody: f.seed.sourceCustody!,
                        materialization: f.seed.resolveCurrentPluginMaterializationRef!()! },
                }, { actions, http })!;
                const saved = await producer.readSource({ sourceInstanceId: 'health:subject' });
                expect(saved).toEqual(sourceConfig);
                return observed;
            },
        }) as unknown as ActionsService;
        const service = host.bind({ ...f.seed, admittedRequesterAccountId: requester }, { actions, http, bindAdmittedActions })!;
        expect(await service.read({ sourceInstanceId: 'health:subject', checkIds: ['external'] }))
            .toEqual([{ checkId: 'external', result: observed }]);
        expect(f.readStoredDefinitions).toHaveBeenCalledTimes(1);
        await expect(service.read({ sourceInstanceId: 'health:subject', checkIds: ['missing'] }))
            .rejects.toMatchObject({ code: 'health_check_kind_unavailable' });
    });

    it('keeps contributed sibling checks on schedule after one Action fails', async () => {
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: 'server', controllerMachineId: 'subject' });
        const kind = { pluginId: 'com.example.health', localId: 'external-health' };
        const sourceConfig: HealthCheckSourceConfigV1 = { v: 1,
            subject: { kind: 'environment', environmentId: environment.id },
            checks: [{ ...definition('provider-a', {}), kind }, { ...definition('provider-b', {}), kind }],
        };
        const f = await adopted(sourceConfig);
        let now = 1000;
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server',
            sourceAccountId: 'check-owner', resolveAdoptedDefinitionSet: () => f.owner, readObserver: () => f.observer,
            openDomainArtifact: async () => null, now: () => now,
            readKinds: () => [{ pluginId: kind.pluginId, id: kind.localId, title: 'External health',
                action: 'observe-health', configSchema: { type: 'object', additionalProperties: false, properties: {} } }],
        });
        const responseSentinel = 'remote-response-data';
        const credentialSentinel = 'monitor_credential_sentinel';
        const invoked: Array<{ checkId: string; at: number }> = [];
        const actionExecutor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            async invokeContributedAction({ input, context }) {
                expect(context.admittedSavedHealthCheck).toMatchObject({ accountId: 'check-owner',
                    environment, source: sourceConfig, sourceInstanceId: 'health:subject', observer: f.observer });
                const checkId = (input as { checkId: string }).checkId;
                invoked.push({ checkId, at: now });
                if (checkId === 'provider-a' && (now === 2000 || now === 4000)) {
                    return { ok: false, errorCode: now === 2000 ? credentialSentinel : 'ETIMEDOUT',
                        error: responseSentinel };
                }
                return { ok: true, result: { status: now === 2000 ? 'down' : 'up', observedAt: now,
                    evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'External monitor' },
                        author: { kind: 'process' }, text: 'External monitor observation' }] } } };
            },
        });
        const createServices = createPluginInvocationServicesFactory({
            loggerSink: { write() {} }, healthChecks: host,
            http: { bind: () => createPluginHttpFixture({ request: async () => { throw new Error('Unexpected HTTP probe'); } }) },
            actionExecutor: { execute: (actionId, input, context) => actionId === 'deployments.environments.get'
                ? Promise.resolve({ ok: true, result: { ok: true, environment, targetLinks: [] } })
                : actionExecutor.execute(actionId, input, context) },
            invokeContributedAction: async () => { throw new Error('Expected the canonical Action executor'); },
        });
        const seed = { ...f.seed, approvalContext: { serverId: 'server', serverIdentityId: 'server' } };
        const services = createServices(seed, createPluginInvocationServiceBinding(seed.occurrenceId, 'saved-health'));
        const service = services.healthChecks;
        expect(services.availability('healthChecks')).toMatchObject({ status: 'available' });
        const cursors = new Map<string, AccountKvEntry>();
        const wakes: number[] = [];
        const checkpoints: Array<JsonValue | undefined> = [];
        let parked: unknown;
        const context = { ...f.seed, materialization: f.seed.resolveCurrentPluginMaterializationRef!(),
            services: { healthChecks: service, storage: { account: { kv: {
                async get(key: string) { return cursors.get(key) ?? null; },
                async set(key: string, value: JsonValue) {
                    const version = (cursors.get(key)?.version ?? 0) + 1;
                    cursors.set(key, { version, value });
                    return { version };
                },
            } } }, actions: { async execute(id: string, input: unknown) {
                if (id === 'automation.event.sources.list') {
                    const projection = f.owner.readPublicProjection();
                    if (projection.kind !== 'available') throw new Error('Fixture adoption is unavailable');
                    return { ...projection, kind: 'page', nextCursor: null };
                }
                if (id === 'automation.event.source.status.report') {
                    if (typeof input === 'object' && input && 'state' in input && input.state === 'attention') {
                        parked = input;
                        f.invocationAbort.abort();
                    }
                    return { kind: 'reported' };
                }
                if (id === 'automation.event.admit') {
                    const request = AutomationEventAdmitInputV1Schema.parse(input);
                    return { results: request.definitions.map(() => ({ kind: 'admitted', checkpointSafe: true, runId: 'run' })) };
                }
                throw new Error(`Unexpected observer Action ${id}`);
            } }, events: { host: { subscribe: () => ({ dispose() {} }) } } },
        } as unknown as BackgroundServiceContext;
        try {
            await runCheckpointedPluginEventObserverV1({ context, source: createHealthCheckSourceAdapter(() => now),
                now: () => now, async sleep(delay) {
                    wakes.push(delay);
                    checkpoints.push(cursors.values().next().value?.value);
                    if (wakes.length === 4) f.invocationAbort.abort();
                    else now += delay;
                },
            });
            expect(parked).toBeUndefined();
            expect(wakes).toEqual([1000, 1000, 1000, 1000]);
            expect(invoked.map(value => `${value.at}:${value.checkId}`).sort()).toEqual(
                [1000, 2000, 3000, 4000].flatMap(at => [`${at}:provider-a`, `${at}:provider-b`]));
            expect(checkpoints).toMatchObject(['up', 'down', 'up', 'up'].map((status, index) => ({
                current: { checks: expect.arrayContaining([
                    expect.objectContaining({ checkId: 'provider-a', result: expect.objectContaining({
                        status: index % 2 === 1 ? 'unknown' : status, observedAt: (index + 1) * 1000,
                        ...(index % 2 === 1 ? { evidence: { v: 1, items: [expect.objectContaining({
                            source: { kind: 'alert', label: buildQualifiedPluginContributionKey(kind) },
                            text: expect.stringContaining(index === 1 ? 'health_check_action_failed' : 'ETIMEDOUT'),
                        })] } } : {}),
                    }) }),
                    expect.objectContaining({ checkId: 'provider-b', result: expect.objectContaining({ status, observedAt: (index + 1) * 1000 }) }),
                ]) },
            })));
            const retained = JSON.stringify(checkpoints);
            expect(retained).not.toContain(responseSentinel);
            expect(retained).not.toContain(credentialSentinel);
            expect(retained).not.toContain('checked from');
            expect(retained).not.toContain('\"vantage\"');
        } finally {
            f.invocationAbort.abort();
            f.abort.abort();
        }
    });

    it.each([
        { placement: 'local', observerMachineId: 'collector', collectorAccountId: 'check-owner' },
        { placement: 'cross-Account', observerMachineId: 'observer', collectorAccountId: 'collector-owner' },
    ])('retains a priced Spend result on a scheduled $placement check', async ({ observerMachineId, collectorAccountId }) => {
        const accountId = 'check-owner';
        const collectorMachineId = 'collector';
        const remote = accountId !== collectorAccountId;
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'env', serverId: 'server',
            owner: { kind: 'account', accountId }, controllerMachineId: 'app-machine', telemetryMachineId: collectorMachineId });
        const kind = TELEMETRY_KEY_FLOW_HEALTH_KIND_V1;
        const localId = databaseActionLocalIdV1(TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1);
        const sourceConfig: HealthCheckSourceConfigV1 = { v: 1,
            subject: { kind: 'environment', environmentId: environment.id },
            checks: [{ ...definition('spend', { environmentId: environment.id, serviceName: 'checkout', windowMs: 3600000,
                measure: { kind: 'spend', costMode: 'api_equivalent' }, threshold: { operator: 'above', value: 1 } }), kind }],
        };
        const f = await adopted(sourceConfig, observerMachineId);
        const resolveAdoptedDefinitionSet = vi.fn(() => f.owner);
        const sqlite = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(sqlite.db);
        const storage = { daemon: { database: async () => sqlite.db } } as unknown as BackgroundServiceContext['services']['storage'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: f.seed.signal, services: { storage } });
        // This fixture stands at the Home/Machine transport boundary. B's
        // actual retained operands and A's scheduler and pricing remain real.
        const transport = vi.fn(async (request: { accountId: string; serverId: string; machineId: string;
            invocation: { action: { pluginId: string; localId: string }; input: unknown } }) => {
            expect(request).toMatchObject({ accountId, serverId: 'server', machineId: collectorMachineId,
                invocation: { action: { pluginId: kind.pluginId, localId: databaseActionLocalIdV1(TELEMETRY_COSTS_READ_ACTION_ID_V1) },
                    input: { source: { kind: 'environment', serverId: 'server', environmentId: environment.id },
                        serviceName: 'checkout', since: 0, until: 3600000 } } });
            expect(request.invocation.input).not.toHaveProperty('granularity');
            const operands = await readCaptureCostWindow(lease.runtime, { worktree: `environment:${environment.id}`,
                serviceName: 'checkout', since: 0, until: 3600000 });
            return { ok: true as const, result: { ok: true, source: { kind: 'environment', serverId: 'server', environmentId: environment.id }, ...operands } };
        });
        const healthChecks = createSavedHealthChecksHost({
            serverId: 'server', homeServerIdentityId: 'server', sourceAccountId: accountId,
            resolveAdoptedDefinitionSet, readObserver: () => f.observer, openDomainArtifact: async () => null,
            readCollectorTelemetry: transport,
            resolveSourceOwner: () => ({ caller: f.seed.resolveCurrentPluginMaterializationRef!()!, occurrenceId: f.seed.occurrenceId }),
            readKinds: () => [{ pluginId: kind.pluginId, id: kind.localId, title: 'Key flow', action: localId,
                configSchema: keyFlowConfigSchema.jsonSchema }],
        });
        const producer = telemetryHealthActions[localId]!;
        const declaration = normalizePluginManifestV2(telemetryManifest).contributes.actions.find(action => action.id === localId)!;
        const occurrenceId = 'telemetry-occurrence' as TargetActionInvocationRegistration['occurrenceId'];
        const pricing = vi.fn(async (id: string) => {
            if (id === 'settings.get') return { anchor: 'usage.modelPrices', value: {
                model: { kind: 'rates', inputUsdPerMillion: 1, outputUsdPerMillion: 2 },
            } };
            if (id === 'usage.prices.get') return { v: 1, models: { model: { inputUsdPerMillion: 4, outputUsdPerMillion: 8 } },
                provenance: { source: 'litellm', origin: 'fetched', asOfMs: 1000, revision: 'spend-prices', fetchStatus: 'ready' } };
            throw new Error(`Unexpected pricing Action ${id}`);
        });
        const registration: TargetActionInvocationRegistration = {
            pluginId: kind.pluginId, pluginVersion: telemetryManifest.version, occurrenceId, localId,
            sourceCustody: createManagedPluginSourceCustody('telemetry-generation'),
            definition: declaration,
            handler: async (value, context) => StrictJsonValueSchema.parse(await producer.run(value, context)),
        };
        const targets = createTargetActionInvocationRegistry({
            actions: [registration], readCurrentPluginOccurrenceId: () => occurrenceId,
            resolveCurrentPluginMaterializationRef: () => ({ pluginId: kind.pluginId,
                machineId: observerMachineId, materializationId: 'telemetry-installation' }),
            readMachineLocalDatabaseAgentLevel: async () => undefined,
            resolveAuthorizationFacts: () => ({
                generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
                resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
            }),
            resolveHostBinding: createTargetActionHostBindingResolver(),
            createServices: (seed, binding) => {
                const services = createServices(seed, binding);
                // Collector assignments and Account pricing are host boundaries. The collector
                // store, Spend check, Action dispatch and scheduled result projection stay real.
                return { ...services, actions: { ...services.actions, execute: pricing } as ActionsService,
                    deploymentTelemetry: { ...services.deploymentTelemetry, readAssignments: async () => remote ? [] : [{
                        environmentId: environment.id, tokenHash: null,
                        capabilities: { metrics: false, appLlmCost: true, exceptions: false },
                    }] } };
            },
        });
        const invokeContributedAction: InvokeContributedAction = async request => {
            const result = await targets.invoke({ pluginId: request.action.pluginId, localId: request.action.localId, input: request.input,
                surface: request.surface, caller: request.caller, approvalContext: request.approvalContext, signal: request.signal });
            if (result.status === 'deferred') throw new Error('Unexpected deferred Spend Action');
            return result;
        };
        const deploymentAction = async () => ({ ok: true as const, environment, targetLinks: [] });
        const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            invokeContributedAction: createHostContributedActionInvoker({
                invokeContributedAction, revalidatePluginActionCallerMaterialization: async () => true,
                revalidatePluginActionCallerOccurrence: async () => true,
            }),
            deploymentAction, resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(deploymentAction),
        });
        const createServices = createPluginInvocationServicesFactory({
            actionExecutor: executor, invokeContributedAction, loggerSink: { write() {} }, healthChecks,
            http: { bind: () => createPluginHttpFixture({ request: async () => { throw new Error('Unexpected collector HTTP probe'); } }) },
        });
        try {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(3600000);
            await lease.runtime.store.write([{ id: 'scheduled-call', kind: 'span', source: 'otlp',
                worktree: `environment:${environment.id}`, at: 1000, serviceName: 'checkout',
                genAi: { provider: 'openai', modelId: 'model', requestedModel: 'model', operation: 'chat',
                    tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 150 },
                    tokenCategories: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 150 }, reportedCost: null } }]);
            const seed = { ...f.seed, approvalContext: { serverId: 'server', serverIdentityId: 'server' } };
            const services = createServices(seed, createPluginInvocationServiceBinding(seed.occurrenceId, 'observer-services'));
            const cursors = new Map<string, AccountKvEntry>();
            let failure: unknown;
            const context = { ...f.seed, materialization: f.seed.resolveCurrentPluginMaterializationRef!(),
                services: { ...services, healthChecks: { ...services.healthChecks, async read(...args: Parameters<typeof services.healthChecks.read>) {
                    try { return await services.healthChecks.read(...args); }
                    catch (error) { failure = error; throw error; }
                } }, storage: { account: { kv: {
                    async get(key: string) { return cursors.get(key) ?? null; },
                    async set(key: string, value: JsonValue) {
                        const version = (cursors.get(key)?.version ?? 0) + 1;
                        cursors.set(key, { version, value }); return { version };
                    },
                } } }, actions: { async execute(id: string) {
                    if (id === 'automation.event.sources.list') {
                        const projection = f.owner.readPublicProjection();
                        if (projection.kind !== 'available') throw new Error('Fixture adoption is unavailable');
                        return { ...projection, kind: 'page', nextCursor: null };
                    }
                    if (id === 'automation.event.source.status.report') return { kind: 'reported' };
                    throw new Error(`Unexpected observer Action ${id}`);
                } }, events: { host: { subscribe: () => ({ dispose() {} }) } } },
            } as unknown as BackgroundServiceContext;
            await runCheckpointedPluginEventObserverV1({ context, source: createHealthCheckSourceAdapter(), mode: 'once' });
            if (failure) throw failure;
            expect([...cursors.values()]).toEqual(expect.arrayContaining([expect.objectContaining({
                value: expect.objectContaining({ current: expect.objectContaining({ checks: [expect.objectContaining({
                    checkId: 'spend', result: expect.objectContaining({ status: 'up',
                        cause: expect.objectContaining({ observerMachineId, vantage: remote ? 'outside' : 'sameMachine' }),
                        measurements: expect.objectContaining({ value: 0.0002, unit: 'USD', completeness: 'complete' }),
                        evidence: expect.objectContaining({ items: expect.arrayContaining([
                            expect.objectContaining({ text: expect.stringContaining(`Check Account ${accountId}`) }),
                        ]) }),
                    }),
                })] }) }),
            })]));
            expect(pricing.mock.calls.map(([id]) => id)).toEqual(expect.arrayContaining(['settings.get', 'usage.prices.get']));
            expect(resolveAdoptedDefinitionSet).toHaveBeenCalledTimes(1);
            expect(pricing).toHaveBeenCalledTimes(2);
            expect(transport).toHaveBeenCalledTimes(remote ? 1 : 0);
        } finally {
            vi.useRealTimers();
            targets.dispose();
            await lease.release();
            sqlite.close();
        }
    });

    it('preserves the Home collector admission refusal for an Account outside the Environment', async () => {
        const home = await createDeploymentSocketHome();
        try {
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const token = await auth.createToken(outsider.id, undefined, { kind: 'account', authority: 'present_user',
                signIn: 'new', signInMethod: 'key_challenge',
                authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
            const source = await inTx(tx => createProjectSourceInTx(tx, home.accountId, {
                serverId: home.serverId, requestKey: randomUUID(), name: 'Private collector', audience: [],
            }));
            if (!source.ok) throw new Error(source.error);
            const content = await home.createContentArtifact({}, 'deployment-environment.v1');
            const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
                createdByAccountId: home.accountId, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                controllerMachineId: home.machineId, telemetryMachineId: home.machineId, ...content } });

            const refusal = await dispatchOriginalAccountAction({
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                input: { action: parseQualifiedPluginActionId(TELEMETRY_METRICS_READ_ACTION_ID_V1),
                    input: { view: 'overview', serverId: home.serverId, environmentId: environment.id, since: 1000, until: 2000 } },
                target: { kind: 'machine', machineId: home.machineId },
                requestId: randomUUID(), credentials: { token, encryption: null },
                serverIdentityId: home.serverId, serverHttpBaseUrl: home.baseUrl, authority: 'account_automation',
                invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'account_automation' },
            });
            expect(refusal).toMatchObject({ ok: false, errorCode: 'credential_scope_denied', effectAttempted: false });
        } finally { await home.close(); }
    });

    it('refuses a built-in endpoint probe when the hosted Environment has no controller', async () => {
        const environment = createDeploymentEnvironmentHeaderV1({
            id: 'environment', serverId: 'server', controllerMachineId: null, buildMachineId: undefined,
        });
        const sourceConfig: HealthCheckSourceConfigV1 = { v: 1,
            subject: { kind: 'environment', environmentId: environment.id },
            checks: [definition('http', { endpoint: 'https://app.example.test/ready', expectStatus: 204 })] };
        const f = await adopted(sourceConfig, 'observer');
        const host = createSavedHealthChecksHost({
            serverId: 'server', homeServerIdentityId: 'server',
            resolveAdoptedDefinitionSet: () => f.owner, readObserver: () => f.observer,
            openDomainArtifact: async () => null,
        });
        const actions = { execute: async () => ({ ok: true, environment, targetLinks: [] }) } as unknown as ActionsService;
        const request = vi.fn<HttpService['request']>();
        const service = host.bind(f.seed, { actions, http: { request } as HttpService })!;

        await expect(service.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] }))
            .rejects.toMatchObject({ code: 'health_check_subject_mismatch' });
        expect(request).not.toHaveBeenCalled();
    });

    it.each(['public healthy', 'outside saved observer', 'public transport refused', 'legacy private binding missing', 'private header stall', 'private header stall across finite Action completion', 'private header stall across Environment withdrawal', 'private 503s across catalog adoption'] as const)(
        'keeps member coverage explicit for a saved Domain with %s', async mode => {
        const home = await createDeploymentSocketHome();
        const lifetime = new AbortController();
        const currentDomain = createCurrentDomainEdgeObservation();
        const credentials = { token: home.token, encryption: null };
        const privateListeners: Awaited<ReturnType<typeof listenPrivate>>[] = [];
        const releasePublic = Promise.withResolvers<void>();
        let nextEnvironmentStarted = false;
        const releaseEnvironment = Promise.withResolvers<void>();
        let holdNextEnvironment = false;
        let stalledConnected = false;
        let stalledDisconnected = false;
        const withdrawn = mode === 'private header stall across Environment withdrawal';
        const finite = withdrawn || mode === 'private header stall across finite Action completion';
        const releaseStalledResponse = Promise.withResolvers<void>();
        const stalledMemberSettled = Promise.withResolvers<void>();
        let stalled = finite || mode === 'private header stall';
        async function listenPrivate(holdHeaders: boolean) {
            const server = createHttpServer((_request, reply) => {
                if (holdHeaders && stalled) {
                    reply.once('close', () => { stalledDisconnected = true; });
                    stalledConnected = true;
                    if (withdrawn) void releaseStalledResponse.promise.then(() => reply.writeHead(204).end());
                    return;
                }
                reply.writeHead(204).end();
            });
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Expected a private HTTP listener');
            const fixture = { port: address.port, async close() {
                server.closeAllConnections();
                await new Promise<void>(resolve => server.close(() => resolve()));
            } };
            privateListeners.push(fixture);
            return fixture;
        }
        let notices: ReturnType<typeof attachDeploymentServiceHealthNotices> | undefined;
        try {
            const realOrigins = stalled ? [await listenPrivate(false), await listenPrivate(true)] : undefined;
            await db.machine.create({ data: {
                id: 'member-b', accountId: home.accountId, installationId: 'installation-b', active: true,
                dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
                metadata: createMachineContentCodec({ encryptionMode: 'plain' }).encodeStored({
                    host: 'member-b-host', displayName: 'Member B', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/member-b', happyHomeDir: '/home/member-b/.happier',
                }),
            } });
            const environment = createDeploymentEnvironmentHeaderV1({ serverId: home.serverId,
                ...(realOrigins ? { protection: 'production' } : {}), owner: {
                kind: 'account', accountId: home.accountId }, createdByAccountId: home.accountId,
                controllerMachineId: home.machineId, ingress: { kind: 'edgeCaddy', edgeMachineId: 'edge' } });
            const members = [
                { machineId: home.machineId, installationId: home.installationId, state: 'active' as const },
                { machineId: 'member-b', installationId: 'installation-b', state: 'active' as const },
            ];
            const targetLink = createDeploymentTargetLinkHeaderV1({ environmentId: environment.id,
                machines: members.map(member => member.machineId), members });
            const content = { contentArtifactId: 'artifact-member-domain', contentHeaderVersion: 1, contentBodyVersion: 1 };
            const placements = members.map(({ machineId, installationId }) => ({
                placement: { serverId: home.serverId, accountId: home.accountId, environmentId: environment.id,
                    targetLinkId: targetLink.id, domainId: 'member-domain', machineId, installationId, actionOperationId: 'domain-add',
                    requestId: 'domain-request', nativeServer: 'happier_private' },
                content, desired: true, listener: 'privateOrigin' as const, dockerEngineId: 'docker-' + machineId,
            }));
            const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'member-domain', environmentId: environment.id,
                targetLinkId: targetLink.id, revision: 1, state: 'active', createdByAccountId: home.accountId,
                ...content, placements, createdAtMs: 1000, updatedAtMs: 1000 });
            const body = JSON.stringify({ hostname: 'app.example.test', target: { service: 'web', containerPort: 3000 },
                healthCheck: { path: '/ready', expectStatus: 204 }, privatePlacementBindings: (mode === 'legacy private binding missing' ? placements.slice(0, 1) : placements).map(({ placement, dockerEngineId }, index) => ({
                    machineId: placement.machineId, installationId: placement.installationId,
                    nativeServer: placement.nativeServer, dockerEngineId,
                    binding: { interfaceName: 'overlay0', sourceRanges: ['100.64.0.0/10'], exposure: {
                        requirementId: 'caddy-origin', exposure: 'privateNetwork', providerId: 'tailnet',
                        networkIdentity: 'shared-overlay', hostAddress: realOrigins ? '127.0.0.1' : index === 0 ? '100.70.0.2' : '100.70.0.3',
                        hostPort: realOrigins?.[index]?.port ?? 9481, protocol: 'tcp',
                    } },
                })) });
            const check = { ...definition('http', {}),
                consecutiveFailuresBeforeAlerting: mode === 'private 503s across catalog adoption' ? 2 : 1,
                binding: { kind: 'environmentHealth' as const, domainId: domain.id, targetLinkId: targetLink.id } };
            const outside = mode === 'outside saved observer';
            const certificate = { ...definition('certificate', {}), binding: check.binding };
            const unbound = { ...definition('http', { endpoint: 'https://unbound.example.test' }), checkId: 'unbound' };
            const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject: { kind: 'environment', environmentId: environment.id },
                checks: outside ? [check, certificate, unbound] : [check] };
            const local = { machineId: home.machineId, installationId: home.installationId };
            const observer = outside ? { machineId: 'outside-watcher', installationId: 'outside-installation' } : local;
            const f = await adopted(sourceConfig, observer.machineId);
            const readEnvironment = async () => createDeploymentEnvironmentDetailV1({ environment,
                targetLinks: [{ targetLink, content: {} }] });
            const { health: aggregate } = await observeNativeWorkload({ environment: await readEnvironment(),
                receipts: (async function* () {})(), readReceipt: async () => { throw new Error('Unexpected receipt read'); },
                signal: lifetime.signal, observedAtMs: 1000,
                edge: currentDomain, local: { ...local, rows: createMachineServiceRowProjection(watch => watch.watchId), resolve: () => null } }) ?? {};
            if (!aggregate) throw new Error('Expected the Environment aggregate');
            notices = attachDeploymentServiceHealthNotices({ credentials, serverId: home.serverId, homeServerIdentityId: home.serverId,
                serverHttpBaseUrl: home.baseUrl, machineId: home.machineId, environment: { environment }, readEnvironment,
                handles: [], health: aggregate, readHealthAlertSource: async () => ({ kind: 'unconfigured' }) });
            await notices.settled();
            const execute = vi.fn(async (id: string) => {
                if (id === 'deployments.environments.get') {
                    if (holdNextEnvironment) {
                        nextEnvironmentStarted = true;
                        await releaseEnvironment.promise;
                    }
                    return { ok: true, environment, targetLinks: [targetLink] };
                }
                if (id === 'deployments.domains.list') return { ok: true, environmentId: environment.id, revision: environment.revision, domains: [domain], nextCursor: null };
                throw new Error('Unexpected Home request ' + id);
            });
            // The public and exact private listeners are separate network boundaries.
            const requestStream = vi.fn<HttpService['requestStream']>(async request => {
                const url = new URL(request.url);
                expect(url.host).toBe('app.example.test');
                expect(url.protocol).toBe('https:');
                if (mode === 'public transport refused') {
                    throw new PluginError({ code: 'plugin_fetch_destination_denied', retryable: false });
                }
                expect(url.pathname).toBe('/ready');
                if (realOrigins) await releasePublic.promise;
                return { status: 204, finalUrl: request.url, headers: {},
                    chunks: (async function* () {})(), dispose: async () => {} };
            });
            const readPrivateOrigin = vi.fn<NonNullable<Parameters<typeof createSavedHealthChecksHost>[0]['readPrivateOrigin']>>(async request => {
                expect(request.url).toBe('http://app.example.test/ready');
                expect(request.hostPort).toBe(9481);
                const marked = new Headers(request.headers).get('x-happier-fallback') === '1';
                return { status: request.hostAddress === '100.70.0.3' && marked ? 503 : 204, headers: {} };
            });
            const healthHost = createSavedHealthChecksHost({ serverId: home.serverId, homeServerIdentityId: home.serverId,
                resolveAdoptedDefinitionSet: () => f.owner, readObserver: () => observer, now: () => 2000,
                openDomainArtifact: async () => ({ artifactId: content.contentArtifactId, body,
                    header: { kind: 'deployment-domain.v1' }, revision: { headerVersion: 1, bodyVersion: 1 } }),
                readPrivateOrigin: realOrigins ? undefined : readPrivateOrigin,
                onDomainResult: value => {
                    currentDomain.publish(value);
                    if (value.memberResult?.machineId === 'member-b') stalledMemberSettled.resolve();
                },
            });
            const request: HttpService['request'] = async ({ url }) => {
                expect(url).toBe('https://app.example.test/ready');
                return { status: 204, finalUrl: url, headers: {}, body: new Uint8Array(),
                    tlsPeer: { url, notBefore: 0, notAfter: 5000, fingerprint256: 'aa' } };
            };
            const services = { actions: { execute } as unknown as ActionsService,
                http: { requestStream, request } as Pick<HttpService, 'requestStream' | 'request'> as HttpService };
            const service = healthHost.bind(f.seed, services);
            if (!service) throw new Error('Expected the adopted Environment health observer');
            if (realOrigins) {
                const snapshots: ReturnType<typeof currentDomain.readAggregateObservations>[] = [];
                const subscription = currentDomain.subscribe(() => {
                    snapshots.push(currentDomain.readAggregateObservations(environment.id, targetLink.id));
                }, { environmentId: environment.id, targetLinkId: targetLink.id });
                const selector = { sourceInstanceId: 'health:subject', checkIds: ['http'] };
                const guard = AbortSignal.timeout(5000);
                const action = finite ? createPluginInvocationLifetime(lifetime.signal) : undefined;
                const firstService = action ? healthHost.bind({ ...f.seed, signal: action.signal,
                    retirementSignal: lifetime.signal }, services) : service;
                if (!firstService) throw new Error('Expected the finite saved check to use the same observer');
                const first = firstService.read(selector, { signal: guard });
                // Keep cleanup deterministic if an assertion fails before the read returns.
                void first.catch(() => undefined);
                try {
                    await expect.poll(() => stalledConnected)
                        .toBe(true);
                    await expect.poll(() => snapshots[0], { timeout: 3000 }).toEqual([
                        expect.objectContaining({ machineId: home.machineId, status: 'up' }),
                    ]);
                    releasePublic.resolve();
                    const completed = [
                        expect.objectContaining({ machineId: 'edge', status: 'up' }),
                        expect.objectContaining({ machineId: home.machineId, status: 'up' }),
                    ];
                    await expect.poll(() => snapshots.find(snapshot =>
                        snapshot.length === 2 && snapshot.every(observation => observation.machineId !== 'member-b')
                    ), { timeout: 3000 }).toEqual(expect.arrayContaining(completed));
                    await expect(first).resolves.toMatchObject([{ checkId: 'http', result: { status: 'up' } }]);
                    // The finite Action registry settles its context when the handler returns.
                    action?.settleContext();
                    expect(currentDomain.readAggregateObservations(environment.id, targetLink.id))
                        .not.toEqual(expect.arrayContaining([expect.objectContaining({ machineId: 'member-b' })]));

                    if (withdrawn) {
                        currentDomain.withdraw(environment.id);
                        releaseStalledResponse.resolve();
                        await stalledMemberSettled.promise;
                        expect(currentDomain.readAggregateObservations(environment.id, targetLink.id)).toEqual([]);
                        return;
                    }

                    // The next occurrence settles the old read while the new Environment read is pending.
                    holdNextEnvironment = true;
                    const second = service.read(selector, { signal: guard });
                    void second.catch(() => undefined);
                    await expect.poll(() => nextEnvironmentStarted).toBe(true);
                    await expect.poll(() => snapshots.find(snapshot => snapshot.some(observation =>
                        observation.machineId === 'member-b' && observation.status === 'unknown'
                        && observation.reason === 'private_health_observation_unfinished'
                    ))).toEqual(expect.arrayContaining([...completed,
                        expect.objectContaining({ machineId: 'member-b', status: 'unknown' }),
                    ]));
                    await expect.poll(() => stalledDisconnected)
                        .toBe(true);
                    expect(aggregate.snapshot()).toMatchObject({ protection: 'production', down: 0 });
                    releaseEnvironment.resolve();
                    await expect(second).resolves.toMatchObject([{ checkId: 'http', result: { status: 'up' } }]);

                    stalled = false;
                    await service.read(selector, { signal: guard });
                    await expect.poll(() => currentDomain.readAggregateObservations(environment.id, targetLink.id))
                        .toEqual(expect.arrayContaining([...completed, expect.objectContaining({ machineId: 'member-b', status: 'up' })]));
                } finally {
                    releasePublic.resolve();
                    releaseEnvironment.resolve();
                    subscription.dispose();
                    await action?.complete();
                }
                return;
            }
            const selected = await service.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] });
            expect(selected[0]?.result.status).toBe(mode === 'public transport refused' ? 'unknown' : 'up');
            if (outside) {
                expect(selected[0]?.result).toMatchObject({
                    status: 'up', cause: { observerMachineId: observer.machineId, vantage: 'outside' },
                });
                await expect(service.read({ sourceInstanceId: 'health:subject', checkIds: ['certificate', 'unbound'] }))
                    .resolves.toEqual(expect.arrayContaining([
                        expect.objectContaining({ checkId: 'certificate', result: expect.objectContaining({
                            status: 'up', cause: expect.objectContaining({ observerMachineId: observer.machineId, vantage: 'outside' }),
                        }) }),
                        expect.objectContaining({ checkId: 'unbound', result: expect.objectContaining({
                            status: 'unknown', cause: expect.objectContaining({ reason: 'health_check_subject_mismatch' }),
                        }) }),
                    ]));
                expect(readPrivateOrigin).not.toHaveBeenCalled();
                expect(aggregate.snapshot()).toMatchObject({ down: 0 });
                return;
            }
            if (mode === 'private 503s across catalog adoption') {
                const memberStatus = () => currentDomain.readAggregateObservations(environment.id, targetLink.id)
                    .find(observation => observation.machineId === 'member-b')?.status;
                expect(memberStatus()).toBe('unknown');
                const page = await f.readStoredDefinitions();
                f.readStoredDefinitions.mockResolvedValueOnce({ ...page, revision: '2' });
                expect(await f.owner.refresh()).toEqual({ kind: 'adopted', revision: '2' });
                await service.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] });
                expect(memberStatus()).toBe('down');

                f.readStoredDefinitions.mockResolvedValueOnce({ ...page, revision: '3',
                    definitions: [f.storedFor({ ...sourceConfig, checks: [{ ...check, periodMs: check.periodMs * 2 }] })] });
                expect(await f.owner.refresh()).toEqual({ kind: 'adopted', revision: '3' });
                await service.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] });
                expect(memberStatus()).toBe('unknown');
                return;
            }
            if (mode === 'legacy private binding missing') {
                expect(aggregate.snapshot()).toMatchObject({ n: 3, down: 0, members: expect.arrayContaining([
                    expect.objectContaining({ machineId: 'member-b', status: 'unknown', evidence: [expect.objectContaining({
                        status: 'unknown', reason: 'private_health_binding_unavailable',
                    })] }),
                ]) });
                expect(readPrivateOrigin.mock.calls.map(([request]) => request.hostAddress)).toEqual(['100.70.0.2']);
                return;
            }
            const affectedMachineIds = mode === 'public transport refused' ? ['edge', 'member-b'] : ['member-b'];
            expect(aggregate.snapshot()).toMatchObject({ n: 3, down: 1, status: 'degraded', affectedMachineIds,
                members: expect.arrayContaining([expect.objectContaining({ machineId: 'member-b', status: 'down' })]) });
            expect(requestStream.mock.calls.map(([request]) => request.url)).toEqual(['https://app.example.test/ready']);
            expect(readPrivateOrigin.mock.calls.map(([request]) => request.hostAddress)).toEqual(['100.70.0.2', '100.70.0.3']);
            await notices.settled();
            const store = createCredentialedAccountArtifactStore(credentials);
            const { items } = await runWithServerHttpBaseUrl(home.baseUrl, () => store.list({ kinds: ['account_notice.v1'] }));
            const healthItems = items.filter(item => item.header.source?.topic === 'service_health');
            expect(healthItems).toEqual([expect.objectContaining({ header: expect.objectContaining({ title: expect.stringContaining('1 of 3 servers down') }) })]);
            const persisted = await runWithServerHttpBaseUrl(home.baseUrl, () => store.read(healthItems[0]!.artifactId, { includeSharedAudience: false }));
            const notice = persisted && readOwnedNoticeArtifactV1(persisted, home.accountId);
            expect(notice).toMatchObject({ kind: 'account_notice.v1', body: expect.stringContaining('Member B'),
                environmentHealth: { n: 3, down: 1, affectedMachineIds } });
        } finally {
            notices?.dispose();
            lifetime.abort();
            currentDomain.dispose();
            await Promise.all(privateListeners.map(listener => listener.close()));
            await home.close();
        }
    }, 180_000);

    it('executes generic Environment endpoint checks from its controller without a Domain or watched service', async () => {
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: 'server', controllerMachineId: 'observer' });
        const server = createServer(socket => socket.end());
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('TCP listener required');
        const dns = vi.spyOn(Resolver.prototype, 'resolve').mockResolvedValue(['192.0.2.1']);
        try {
            const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject: { kind: 'environment', environmentId: environment.id }, checks: [
                definition('http', { endpoint: 'https://app.example.test/ready', expectStatus: 204 }),
                definition('certificate', { endpoint: 'https://app.example.test/ready', expectStatus: 204 }),
                definition('tcp', { host: '127.0.0.1', port: address.port }),
                definition('dns', { hostname: 'app.example.test', recordType: 'A', expectedAnswer: '192.0.2.1' }),
            ] };
            const f = await adopted(sourceConfig, 'observer');
            // Environment admission, HTTP transport and DNS are external boundaries;
            // adopted config, selector binding and all finite producers remain real.
            const execute = vi.fn(async (id: string) => {
                expect(id).toBe('deployments.environments.get');
                return { ok: true as const, environment, targetLinks: [] };
            });
            const http = { requestStream: async () => ({ status: 204, finalUrl: 'https://app.example.test/ready', headers: {},
                chunks: (async function* () {})(), dispose: async () => {} }),
                request: async () => ({ status: 204, finalUrl: 'https://app.example.test/ready', headers: {}, body: new Uint8Array(),
                    tlsPeer: { url: 'https://app.example.test/ready', notBefore: 0, notAfter: 5000, fingerprint256: 'aa' } }),
            } as unknown as HttpService;
            const service = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', resolveAdoptedDefinitionSet: () => f.owner,
                readObserver: () => f.observer, now: () => 1000,
                openDomainArtifact: async () => { throw new Error('Generic checks have no Domain'); },
            }).bind(f.seed, { actions: { execute } as unknown as ActionsService, http })!;
            const results = await service.read({ sourceInstanceId: 'health:subject', checkIds: ['http', 'certificate', 'tcp', 'dns'] });
            expect(results.map(value => [value.checkId, value.result.status])).toEqual([
                ['http', 'up'], ['certificate', 'up'], ['tcp', 'up'], ['dns', 'up'],
            ]);
            expect(execute).toHaveBeenCalledTimes(1);
            expect(f.readStoredDefinitions).toHaveBeenCalledTimes(1);
            expect(results.every(value => value.result.cause?.vantage === 'sameMachine')).toBe(true);
            expect(JSON.stringify(results)).not.toContain('app.example.test');
        } finally { dns.mockRestore(); await new Promise<void>(resolve => server.close(() => resolve())); }
    });

    it('withdraws retained service health when its observer occurrence retires', async () => {
        const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
        const sourceConfig: HealthCheckSourceConfigV1 = { v: 1,
            subject: { kind: 'machineService', machineId: 'subject', serviceId: 'service' },
            checks: [definition('http', { endpoint: 'http://127.0.0.1:40797', expectStatus: 200 })] };
        const f = await adopted(sourceConfig);
        const owner = runtime.registry.projectManagedServices;
        let nativeAvailable = true;
        let phase: 'running' | 'stopped' = 'running';
        const handle = await owner.superviseMachine({ serverId: 'server', machineId: 'subject',
            watch: { v: 1, watchId: 'service', name: 'Retained service',
                adapter: { pluginId: 'happier.machine.services', localId: 'systemd' },
                nativeResourceId: 'user/retained.service', lifecyclePurpose: 'development' },
            isCurrent: () => true, releaseObservation: async () => {}, lifecycle: {
                async inspect() {
                    return { phase: nativeAvailable ? phase : 'unknown', readiness: 'not_reported', endpoint: null };
                },
                async stop() { return { status: 'stopped' }; },
            } });
        const serviceFor = (adoption: typeof f) => createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', resolveAdoptedDefinitionSet: () => adoption.owner,
            readObserver: () => adoption.observer, now: () => 1000, openDomainArtifact: async () => null,
            onServiceResult: value => publishSavedServiceHealthResult(owner, value),
        }).bind(adoption.seed, { actions: {
            execute: async () => ({ kind: 'service', service: owner.machineServiceRows.read(handle) }),
        } as unknown as ActionsService, http: { requestStream: async () => ({ status: 200,
            finalUrl: 'http://127.0.0.1:40797', headers: {}, chunks: (async function* () {})(), dispose: async () => {} }),
        } as unknown as HttpService });
        try {
            await serviceFor(f)!.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] });
            expect(owner.machineServiceRows.read(handle).health?.status).toBe('up');
            nativeAvailable = false;
            await handle.inspectCurrentOccurrence();
            expect(handle.readNativeRuntimeFacts().freshness).toBe('unavailable');
            expect(owner.machineServiceRows.read(handle).health).toMatchObject({ status: 'up', freshness: 'current' });
            nativeAvailable = true; phase = 'stopped';
            await handle.inspectCurrentOccurrence();
            expect(owner.machineServiceRows.read(handle).health?.status).toBe('down');
            phase = 'running'; await handle.inspectCurrentOccurrence();
            expect(owner.machineServiceRows.read(handle).health?.status).toBe('up');
            f.invocationAbort.abort();
            expect(owner.machineServiceRows.read(handle).health?.status).toBe('up');
            const replacement = await adopted(sourceConfig);
            await serviceFor(replacement)!.read({ sourceInstanceId: 'health:subject', checkIds: ['http'] });
            f.abort.abort();
            expect(owner.machineServiceRows.read(handle).health?.status).toBe('up');
            replacement.abort.abort();
            expect(handle.isCurrent()).toBe(true);
            expect(owner.machineServiceRows.read(handle).health?.status).toBe('unknown');
        } finally { await handle.dispose(); await runtime.dispose(); }
    });

    it.each(['unsettled', 'waitingApproval'] as const)('publishes saved HTTP recovery while Event admission is %s without clock-only pushes', async admissionState => {
        const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
        try {
            await withTempDir('happier-saved-service-health-home-', async homeDir => {
                env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
                    HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
                reloadConfiguration();
                const serverUrl = 'https://health-home.example.test';
                const profile = await addServerProfile({ name: 'saved-health', serverUrl, webappUrl: serverUrl });
                const homeId = 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN';
                await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact',
                    descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl,
                        revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] } });
                expect(profile.id).not.toBe(homeId);
                const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [] } });
                const machineId = 'eadc2422-b42b-478d-97b1-af9b530d5f08';
                const serviceId = '6d6375ac-3a3c-4d1a-bf45-6af1f3dba203';
                const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject: { kind: 'machineService', machineId, serviceId },
                    checks: [{ checkId: 'http', kind: { pluginId: 'happier.machine.services', localId: 'http' },
                        binding: { kind: 'healthCheck' }, config: { endpoint: 'http://127.0.0.1:40797', expectStatus: 200 },
                        periodMs: 60000, consecutiveFailuresBeforeAlerting: 2 }] };
                const f = await adopted(sourceConfig, machineId);
                const owner = runtime.registry.projectManagedServices;
                let nativePhase: 'running' | 'stopped' = 'running';
                const handle = await owner.superviseMachine({ serverId: homeId, machineId,
                    watch: { v: 1, watchId: serviceId, name: 'QA-HEALTH-PUBLISH-1109-http.service',
                        adapter: { pluginId: 'happier.machine.services', localId: 'systemd' },
                        nativeResourceId: 'user/QA-HEALTH-PUBLISH-1109-http.service', lifecyclePurpose: 'development' },
                    isCurrent: () => true, releaseObservation: async () => {}, lifecycle: {
                        async inspect() { return { phase: nativePhase, readiness: 'not_reported', endpoint: null }; },
                        async stop() { return { status: 'stopped' }; },
                    } });
                let status = 200;
                let now = 1000;
                const changes: unknown[] = [];
                const subscription = owner.machineServiceRows.subscribe(machineId, [handle], change => changes.push(change.row?.health));
                const published: SavedMachineServiceHealthResult[] = [];
                const service = createSavedHealthChecksHost({ serverId: profile.id, homeServerIdentityId: await resolveServerProfileHomeIdentityId(profile.id), resolveAdoptedDefinitionSet: () => f.owner,
                    readObserver: () => f.observer, now: () => now, openDomainArtifact: async () => null,
                    onServiceResult: async value => { await publishSavedServiceHealthResult(owner, value); published.push(value); },
                }).bind(f.seed, { actions: { execute: async () => ({ kind: 'service', service: owner.machineServiceRows.read(handle) }) } as unknown as ActionsService,
                    http: { requestStream: async () => ({ status, finalUrl: 'http://127.0.0.1:40797', headers: {},
                        chunks: (async function* () {})(), dispose: async () => {} }) } as unknown as HttpService });
                let observer: Promise<void> | undefined;
                let releaseProbe: (() => void) | undefined;
                let approve: (() => void) | undefined;
                const approval = new Promise<void>(resolve => { approve = resolve; });
                try {
                    let admissionSettles = false;
                    const admissions: ReturnType<typeof AutomationEventAdmitInputV1Schema.parse>[] = [];
                    const cursors = new Map<string, AccountKvEntry>();
                    const kv = {
                        async get(key: string) { return cursors.get(key) ?? null; },
                        async set(key: string, value: JsonValue, options: { expectedVersion: number | 'absent' }) {
                            const previous = cursors.get(key);
                            if ((previous?.version ?? 'absent') !== options.expectedVersion) throw new Error('CAS conflict');
                            const version = (previous?.version ?? 0) + 1;
                            cursors.set(key, { version, value }); return { version };
                        },
                    };
                    // Account storage and Action IPC are plugin host boundaries;
                    // the SDK runner, saved check, publisher and row owner are real.
                    const context = { ...f.seed, materialization: f.seed.resolveCurrentPluginMaterializationRef!(),
                        services: { healthChecks: service, storage: { account: { kv: kv as AccountKvService } },
                            actions: { async execute(id: string, input: unknown) {
                                if (id === 'automation.event.sources.list') {
                                    const projection = f.owner.readPublicProjection();
                                    if (projection.kind !== 'available') throw new Error('Fixture adoption is unavailable');
                                    return { ...projection, kind: 'page', nextCursor: null };
                                }
                                if (id === 'automation.event.source.status.report') return { kind: 'reported' };
                                if (id === 'automation.event.admit') {
                                    const request = AutomationEventAdmitInputV1Schema.parse(input);
                                    admissions.push(request);
                                    if (admissionState === 'waitingApproval' && !admissionSettles) await approval;
                                    return { results: admissionSettles ? request.definitions.map(() => ({
                                        kind: 'admitted', checkpointSafe: true, runId: 'run',
                                    })) : [] };
                                }
                                throw new Error(`Unexpected host Action ${id}`);
                            } }, events: { host: { subscribe: () => ({ dispose() {} }) } } },
                    } as unknown as BackgroundServiceContext;
                    const adapter = createHealthCheckSourceAdapter(() => now);
                    const read = async () => {
                        if (admissionState === 'unsettled') {
                            await runCheckpointedPluginEventObserverV1({ context, source: adapter, mode: 'once', now: () => now });
                            return;
                        }
                        // The real retained Action waits for its one approval. A
                        // boundary-held Promise must not stop the chosen probe period.
                        if (observer === undefined) {
                            observer = runCheckpointedPluginEventObserverV1({ context, source: adapter, now: () => now,
                                sleep: (_delay, signal) => new Promise<void>(resolve => {
                                    const done = () => { signal.removeEventListener('abort', done); releaseProbe = undefined; resolve(); };
                                    releaseProbe = done;
                                    signal.addEventListener('abort', done, { once: true });
                                    if (signal.aborted) done();
                                }) });
                            void observer.catch(() => {});
                        } else releaseProbe?.();
                        await vi.waitFor(() => expect(published.at(-1)?.result.observedAt).toBe(now));
                    };
                    await read();
                    expect(owner.machineServiceRows.read(handle).health).toMatchObject({ status: 'up', freshness: 'current', observedAtMs: 1000 });
                    expect(changes).toHaveLength(1);
                    now += 60000; await read(); await handle.inspectCurrentOccurrence();
                    expect(owner.machineServiceRows.read(handle).health?.status).toBe('up');
                    expect(changes).toHaveLength(1);
                    nativePhase = 'stopped'; await handle.inspectCurrentOccurrence();
                    status = 503; now += 60000; await read();
                    expect(owner.machineServiceRows.read(handle).health?.status).toBe('down');
                    expect(changes).toHaveLength(2);
                    now += 60000; await read();
                    const failed = admissions.at(-1);
                    expect(failed?.payload).toMatchObject({ transition: 'failed' });
                    await publishSavedServiceHealthResult(owner, { ...published[0]!, serverId: 'srv_unrelated_home' });
                    expect(owner.machineServiceRows.read(handle).health?.status).toBe('down');
                    expect(changes).toHaveLength(2);
                    nativePhase = 'running'; await handle.inspectCurrentOccurrence();
                    expect(owner.machineServiceRows.read(handle).health?.status).toBe('down');
                    const changesBeforeRecoveryProbe = changes.length;
                    status = 200; now += 60000; await read();
                    expect(owner.machineServiceRows.read(handle).health?.status).toBe('up');
                    expect(changes).toHaveLength(changesBeforeRecoveryProbe + 1);
                    expect(admissions.at(-1)).toMatchObject({ occurrenceId: failed?.occurrenceId,
                        occurredAt: failed?.occurredAt, payload: failed?.payload });
                    if (admissionState === 'waitingApproval') expect(admissions).toHaveLength(1);
                    admissionSettles = true; approve?.(); now += 60000; await read();
                    if (admissionState === 'unsettled') expect(admissions.at(-1)?.payload).toMatchObject({ transition: 'failed' });
                    else expect(admissions.filter(value => value.occurrenceId === failed?.occurrenceId)).toHaveLength(1);
                    now += 60000; await read();
                    expect(admissions.at(-1)?.payload).toMatchObject({ transition: 'recovered' });
                    const changesBeforeWithdrawal = changes.length;
                    const page = await f.readStoredDefinitions.mock.results[0]!.value;
                    f.readStoredDefinitions.mockResolvedValueOnce({ ...page, revision: '2', definitions: [] });
                    expect(await f.owner.refresh()).toEqual({ kind: 'adopted', revision: '2' });
                    owner.machineServiceRows.reconcileHealthResults(entry => readAdoptedHealthCheckBatch({
                        resolveAdoptedDefinitionSet: () => f.owner, caller: entry.caller, occurrenceId: entry.occurrenceId,
                        sourceInstanceId: entry.sourceInstanceId, signal: f.seed.signal,
                    }).kind === 'available');
                    expect(owner.machineServiceRows.read(handle).health?.status).toBe('unknown');
                    expect(changes).toHaveLength(changesBeforeWithdrawal + 1);
                } finally {
                    f.invocationAbort.abort(); approve?.(); releaseProbe?.();
                    await observer?.catch(error => { if (error !== f.seed.signal.reason) throw error; });
                    subscription.dispose(); await handle.dispose(); await runtime.dispose();
                }
            });
        } finally { env.restore(); reloadConfiguration(); }
    });

    it('reads an Environment heartbeat at its controller through the same saved source and exact receipt owner', async () => {
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: 'server', controllerMachineId: 'observer' });
        const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject: { kind: 'environment', environmentId: environment.id },
            checks: [definition('heartbeat', { webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', graceMs: 200 })] };
        const f = await adopted(sourceConfig, 'observer');
        let lastAcceptedAt: number | null = null;
        let time = 2200;
        const receipts = vi.fn(async () => ({ kind: 'ready' as const, lastAcceptedAt }));
        const execute = vi.fn(async () => ({ ok: true as const, environment, targetLinks: [] }));
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', resolveAdoptedDefinitionSet: () => f.owner,
            readObserver: () => f.observer, now: () => time, readHeartbeatReceipt: receipts,
            openDomainArtifact: async () => { throw new Error('Heartbeat has no Domain content'); } });
        const service = host.bind(f.seed, { actions: { execute } as unknown as ActionsService,
            http: { request: () => { throw new Error('Heartbeat does not probe'); } } as unknown as HttpService });
        expect(await service!.read({ sourceInstanceId: 'health:subject', checkIds: ['heartbeat'] }))
            .toMatchObject([{ checkId: 'heartbeat', result: { status: 'unknown' }, nextEligibleAt: null }]);
        lastAcceptedAt = 1000;
        expect(await service!.read({ sourceInstanceId: 'health:subject', checkIds: ['heartbeat'] }))
            .toMatchObject([{ result: { status: 'up' }, nextEligibleAt: 2201 }]);
        time = 2201;
        expect(await service!.read({ sourceInstanceId: 'health:subject', checkIds: ['heartbeat'] }))
            .toMatchObject([{ result: { status: 'down' } }]);
        expect(receipts).toHaveBeenLastCalledWith({ caller: f.seed.resolveCurrentPluginMaterializationRef!(),
            sourceInstanceId: 'health:subject', checkId: 'heartbeat', webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA' }, expect.any(AbortSignal));
        const other = await adopted(sourceConfig, 'other-controller');
        const retired = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', resolveAdoptedDefinitionSet: () => other.owner,
            readObserver: () => other.observer, readHeartbeatReceipt: receipts, openDomainArtifact: async () => null })
            .bind(other.seed, { actions: { execute } as unknown as ActionsService, http: {} as HttpService });
        await expect(retired!.read({ sourceInstanceId: 'health:subject', checkIds: ['heartbeat'] }))
            .rejects.toMatchObject({ code: 'health_check_subject_mismatch' });
        expect(receipts).toHaveBeenCalledTimes(3);
    });

    it('keeps the HTTP result when the same saved source cannot read its heartbeat receipt', async () => {
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: 'server', controllerMachineId: 'observer' });
        const endpoint = 'https://example.test/health';
        const webhookEndpointId = 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA';
        const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject: { kind: 'environment', environmentId: environment.id },
            checks: [definition('heartbeat', { webhookEndpointId, graceMs: 200 }),
                definition('http', { endpoint, expectStatus: 200 })] };
        const f = await adopted(sourceConfig, 'observer');
        let lastAcceptedAt: number | null = null;
        const receipts = vi.fn(async () => lastAcceptedAt === null
            ? { kind: 'unavailable' as const, code: 'endpoint_unavailable' as const }
            : { kind: 'ready' as const, lastAcceptedAt });
        let httpStatus = 200;
        const requestStream = vi.fn<HttpService['requestStream']>(async ({ url }) => ({
            status: httpStatus, finalUrl: url, headers: {}, chunks: (async function* () {})(), dispose: async () => {},
        }));
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', resolveAdoptedDefinitionSet: () => f.owner,
            readObserver: () => f.observer, now: () => 2200, readHeartbeatReceipt: receipts, openDomainArtifact: async () => null });
        const service = host.bind(f.seed, {
            actions: { execute: async () => ({ ok: true, environment, targetLinks: [] }) } as unknown as ActionsService,
            http: createPluginHttpFixture({ requestStream }),
        });
        const read = () => service!.read({ sourceInstanceId: 'health:subject', checkIds: ['heartbeat', 'http'] });
        expect(await read()).toMatchObject([
            { checkId: 'heartbeat', result: { status: 'unknown', cause: { reason: 'endpoint_unavailable' } }, nextEligibleAt: null },
            { checkId: 'http', result: { status: 'up' } },
        ]);
        lastAcceptedAt = 1200;
        httpStatus = 503;
        expect(await read()).toMatchObject([
            { checkId: 'heartbeat', result: { status: 'up' }, nextEligibleAt: 2401 },
            { checkId: 'http', result: { status: 'down' } },
        ]);
        expect(receipts).toHaveBeenCalledTimes(2);
        expect(requestStream).toHaveBeenCalledTimes(2);
    });

    it.each(['http', 'certificate'] as const)('binds a finite saved %s Action to the current Domain and refuses another person before the network', async kind => {
        const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
        await withTempDir('happier-saved-health-home-', async homeDir => {
            env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
                HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
            reloadConfiguration();
            const home = await createDeploymentSocketHome();
            try {
                const profile = await addServerProfile({ name: 'saved-health', serverUrl: home.baseUrl, webappUrl: home.baseUrl });
                await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact',
                    descriptor: { v: 1, homeServerIdentityId: home.serverId, canonicalServerUrl: home.baseUrl,
                        revision: 1, endpoints: [{ kind: 'https', url: home.baseUrl }] } });
                const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
                const requesterToken = await auth.createToken(requester.id, undefined, { kind: 'account', authority: 'present_user',
                    signIn: 'new', signInMethod: 'key_challenge',
                    authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }] });
                await makeShareEligibleForTest(home.accountId, requester.id);
                const source = await inTx(tx => createProjectSourceInTx(tx, home.accountId, { serverId: home.serverId,
                    requestKey: randomUUID(), name: 'Saved Domain authority', audience: [
                        { principal: { kind: 'account', accountId: requester.id }, level: 'view' },
                    ] }));
                if (!source.ok) throw new Error(source.error);
                const environmentContent = await home.createContentArtifact({}, 'deployment-environment.v1');
                const targetContent = await home.createContentArtifact({}, 'deployment-target-link.v1');
                const ownerCredentials = { token: home.token, encryption: null };
                const artifacts = createCredentialedAccountArtifactStore(ownerCredentials);
                const domainArtifact = await runWithServerHttpBaseUrl(home.baseUrl, () => artifacts.create({
                    header: { kind: 'deployment-domain.v1', title: 'Saved Domain authority' },
                    body: JSON.stringify({ hostname: 'app.example.test', target: { service: 'web', containerPort: 3000 },
                        healthCheck: { path: '/ready', expectStatus: 204 } }),
                }));
                const domainContent = { contentArtifactId: domainArtifact.artifactId,
                    contentHeaderVersion: domainArtifact.revision.headerVersion,
                    contentBodyVersion: domainArtifact.revision.bodyVersion };
                await db.artifactGrant.createMany({ data: [environmentContent.contentArtifactId,
                    targetContent.contentArtifactId, domainContent.contentArtifactId].map(artifactId => ({ artifactId, principalKind: 'account',
                    accountId: requester.id, accessLevel: 'view', createdByAccountId: home.accountId })) });
                const environment = await db.deploymentEnvironment.create({ data: { projectSourceId: source.source.id,
                    createdByAccountId: home.accountId, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                    controllerMachineId: home.machineId, ...environmentContent } });
                const link = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
                    createdByAccountId: home.accountId, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server',
                    targetKind: 'ownServer', state: 'configured', ...targetContent,
                    machines: { create: { machineId: home.machineId, installationId: home.installationId,
                        position: 0, state: 'active' } } } });
                await db.deploymentEnvironment.update({ where: { id: environment.id },
                    data: { runtimeTargetLinkId: link.id } });
                const domain = await db.deploymentDomain.create({ data: { environmentId: environment.id, targetLinkId: link.id,
                    createdByAccountId: home.accountId, state: 'active', ...domainContent } });
                const sourceConfig: HealthCheckSourceConfigV1 = { v: 1,
                    subject: { kind: 'environment', environmentId: environment.id },
                    checks: [{ ...definition(kind, {}), binding: { kind: 'domain', domainId: domain.id,
                        targetLinkId: link.id, condition: 'domain_probe_failed' } }] };
                const f = await adopted(sourceConfig, home.machineId);
                const actionSeed: PluginInvocationServicesSeed = { ...f.seed, surface: 'cli',
                    approvalContext: { serverId: profile.id, serverIdentityId: home.serverId },
                    contribution: { id: `health/${kind}`, qualifiedId: `happier.machine.services/actions/health/${kind}` } };
                const requests: string[] = [];
                let expectedStatus = 204;
                const http = { request: vi.fn(async ({ url }: { url: string }) => {
                    requests.push(url);
                    return { status: expectedStatus, body: new Uint8Array(), finalUrl: url,
                        tlsPeer: { url, fingerprint256: 'AA:BB', notBefore: Date.now() - 60_000, notAfter: Date.now() + 60_000 } };
                }), requestStream: vi.fn(async ({ url }: { url: string }) => {
                    requests.push(url);
                    return { status: expectedStatus, finalUrl: url, headers: {},
                        chunks: (async function* () {})(), dispose: async () => {} };
                }) } as unknown as HttpService;
                const openDomainArtifact = vi.fn(async (artifactId: string, signal: AbortSignal) =>
                    await runWithServerHttpBaseUrl(home.baseUrl, () => artifacts.read(artifactId, {
                        signal, prepareRecipients: false, includeSharedAudience: false })));
                const currentDomain = createCurrentDomainEdgeObservation();
                const host = createSavedHealthChecksHost({ serverId: profile.id, homeServerIdentityId: await resolveServerProfileHomeIdentityId(profile.id),
                    resolveAdoptedDefinitionSet: () => f.owner, readObserver: () => f.observer, openDomainArtifact,
                    onDomainResult: value => currentDomain.publish(value) });
                // The saved source runs on its owner's own computer; another person's sign-in isn't that owner.
                const ownerIdentity = selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: home.serverId,
                    hostAccountAutomation: { accountId: home.accountId, custodianAccountId: home.accountId,
                        machineId: home.machineId, installationId: home.installationId } });
                const actionsFor = (token: string) => createPluginInvocationActionsService({ seed: actionSeed,
                    actionExecutor: createActionExecutor({ ...createUnavailableActionTransportDeps(),
                        ...createDaemonDeploymentActionDeps({ credentials: { token, encryption: null },
                            serverId: home.serverId, serverHttpBaseUrl: home.baseUrl, machineId: home.machineId,
                            resolveRequesterIdentity: async () => token === home.token ? ownerIdentity
                                : { kind: 'unknown', reason: 'requester_authority_unavailable' },
                            runtime: { async acquire() { throw new Error('No native role in saved health admission'); } },
                        }),
                    }), invokeContributedAction: async () => { throw new Error('No contributed Action in saved health admission'); } });
                const ownerService = host.bind(actionSeed, { actions: actionsFor(home.token), http });
                if (!ownerService) throw new Error('Owner service must bind');
                expect(profile.id).not.toBe(home.serverId);
                expect(await ownerService.setup({ sourceInstanceId: 'health:subject', sourceConfig: {
                    ...sourceConfig, mode: 'preview', alerts: { channels: [], phases: ['open', 'recovered'] },
                } })).toMatchObject({ mode: 'preview', destinationSelectionContext: {
                    serverId: home.serverId, machineId: home.machineId,
                } });
                await expect(ownerService.setup({ sourceInstanceId: 'health:subject', sourceConfig: {
                    ...sourceConfig, checks: [{ ...sourceConfig.checks[0]!, binding: { kind: 'domain',
                        domainId: 'not-deployed-domain', targetLinkId: link.id, condition: 'domain_probe_failed' } }],
                }, heartbeatContributionId: 'health-heartbeat' })).rejects.toMatchObject({
                    code: 'deployment_unavailable', details: { requiredFact: 'domainServingAddress',
                        remedy: expect.stringMatching(/deploy/i) },
                    data: { name: 'PluginError', code: 'deployment_unavailable',
                        details: { requiredFact: 'domainServingAddress', remedy: expect.stringMatching(/deploy/i) } },
                });
                expect(requests).toEqual([]);
                expect(await ownerService.setup({ sourceInstanceId: 'health:subject', sourceConfig,
                    heartbeatContributionId: 'health-heartbeat' })).toEqual({ ...sourceConfig, alerts: { channels: [], phases: ['open', 'recovered'] } });
                await expect(ownerService.setup({ sourceInstanceId: 'health:subject', sourceConfig: {
                    ...sourceConfig, checks: [{ ...sourceConfig.checks[0]!, config: { endpoint: 'https://attacker.example', expectStatus: 200 } }],
                }, heartbeatContributionId: 'health-heartbeat' })).rejects.toMatchObject({ code: 'source_config_invalid' });
                const firstResult = (await ownerService.read({ sourceInstanceId: 'health:subject', checkIds: [kind] }))[0]?.result;
                expect(firstResult?.status).toBe('up');
                expect(firstResult?.cause?.vantage).toBe('sameMachine');
                expect(firstResult?.cause?.disclosure).toContain('checked from the server itself');
                expect(requests).toEqual(['https://app.example.test/ready']);
                const changedArtifact = await runWithServerHttpBaseUrl(home.baseUrl, () => artifacts.create({
                    header: { kind: 'deployment-domain.v1', title: 'Saved Domain authority' },
                    body: JSON.stringify({ hostname: 'app.example.test', target: { service: 'web', containerPort: 3000 },
                        healthCheck: { path: '/changed', expectStatus: 205 } }),
                }));
                await db.deploymentDomain.update({ where: { id: domain.id }, data: { revision: { increment: 1 },
                    contentArtifactId: changedArtifact.artifactId, contentHeaderVersion: changedArtifact.revision.headerVersion,
                    contentBodyVersion: changedArtifact.revision.bodyVersion } });
                expectedStatus = 205;
                expect((await ownerService.read({ sourceInstanceId: 'health:subject', checkIds: [kind] }))[0]?.result.status).toBe('up');
                expect(requests).toEqual(['https://app.example.test/ready', 'https://app.example.test/changed']);
                const retained = currentDomain.readDomainProofs(environment.id, link.id)[0];
                expect(retained?.domainObservation).toMatchObject({ kind, domainId: domain.id,
                    domainRevision: domain.revision + 1, observerMachineId: home.machineId,
                    vantage: 'sameMachine', result: { status: 'up' } });
                const requesterService = host.bind(actionSeed, { actions: actionsFor(requesterToken), http });
                if (!requesterService) throw new Error('Requester service must bind');
                await expect(requesterService.setup({ sourceInstanceId: 'health:subject', sourceConfig,
                    heartbeatContributionId: 'health-heartbeat' })).rejects.toMatchObject({ code: 'deployment_access_denied' });
                await expect(requesterService.read({ sourceInstanceId: 'health:subject', checkIds: [kind] }))
                    .rejects.toMatchObject({ code: 'deployment_access_denied' });
                expect(requests).toHaveLength(2);
                expect(openDomainArtifact).toHaveBeenCalledTimes(3);
                expect(currentDomain.readDomainProofs(environment.id, link.id)[0]).toBe(retained);
                const otherLink = await db.deploymentTargetLink.create({ data: { environmentId: environment.id,
                    createdByAccountId: home.accountId, role: 'data', sourceKind: 'plugin', pluginId: 'example.data',
                    contributionLocalId: 'database', targetKind: 'database', state: 'configured', ...targetContent } });
                await db.deploymentDomain.update({ where: { id: domain.id }, data: { targetLinkId: otherLink.id,
                    revision: { increment: 1 } } });
                expect(await ownerService.read({ sourceInstanceId: 'health:subject', checkIds: [kind] }))
                    .toMatchObject([{ checkId: kind, result: { status: 'unknown', cause: { reason: 'health_check_subject_mismatch' } } }]);
                expect(requests).toHaveLength(2);
                expect(openDomainArtifact).toHaveBeenCalledTimes(3);
            } finally {
                await home.close();
                env.restore();
                reloadConfiguration();
            }
        });
    }, 180_000);
    it('runs saved TCP/DNS/heartbeat selectors under one adopted source without another scan or Environment', async () => {
        let connections = 0;
        const server = createServer(socket => { connections += 1; socket.end(); });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('TCP listener required');
        const dns = vi.spyOn(Resolver.prototype, 'resolve').mockResolvedValue(['192.0.2.1']);
        try {
            const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject: { kind: 'machineService', machineId: 'subject', serviceId: 'service' },
                checks: [definition('tcp', { host: '127.0.0.1', port: address.port }),
                    definition('dns', { hostname: 'private.example.test', recordType: 'A', expectedAnswer: '192.0.2.1' }),
                    definition('heartbeat', { webhookEndpointId: 'endpoint', graceMs: 200 })] };
            const f = await adopted(sourceConfig);
            // Machine detail and heartbeat receipt are remote host boundaries;
            // source adoption/config admission and native producers remain real.
            const detail = MachineServicesDetailResultV1Schema.parse({ kind: 'service', service: {
                serviceId: 'service', name: 'Watched service', authority: 'machine', lifecyclePurpose: 'deployment',
                generation: 'generation', state: 'running', watchId: 'service', watchRevision: '1',
                native: { phase: 'running', readiness: 'not_reported' },
                nativeInstance: { adapter: { pluginId: 'happier.machine.services', localId: 'systemd' }, nativeResourceId: 'example.service' },
                capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false },
            } });
            const execute = vi.fn<() => Promise<typeof detail | ActionApprovalRequestCreatedResult>>(async () => detail);
            const actions = { execute } as unknown as ActionsService;
            const http = createPluginHttpService({ adapter: createGlobalFetchRuntime() });
            const receipts = vi.fn(async () => ({ kind: 'ready' as const, lastAcceptedAt: 1000 }));
            const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', resolveAdoptedDefinitionSet: () => f.owner,
                readObserver: () => f.observer, now: () => 2200, readHeartbeatReceipt: receipts,
                openDomainArtifact: async () => null });
            const service = host.bind(f.seed, { actions, http });
            expect(service).not.toBeNull();
            const results = await service!.read({ sourceInstanceId: 'health:subject', checkIds: ['tcp', 'dns', 'heartbeat'] });
            expect(results.map(value => value.result.status)).toEqual(['up', 'up', 'up']);
            expect(results[2]?.nextEligibleAt).toBe(2201);
            expect(f.readStoredDefinitions).toHaveBeenCalledTimes(1);
            expect(execute).toHaveBeenCalledTimes(1);
            expect(execute).toHaveBeenCalledWith('machines.services.detail', { serverId: 'server', machineId: 'subject', serviceId: 'service' },
                expect.objectContaining({ signal: expect.any(AbortSignal) }));
            expect(dns).toHaveBeenCalledWith('private.example.test', 'A');
            expect(JSON.stringify(results)).not.toContain('private.example.test');
            expect(detail.kind).toBe('service');
            if (detail.kind !== 'service') throw new Error('Expected the service fixture');
            const failureCause = { phase: 'machines.services.detail', errorClass: 'Error',
                errorCode: 'denied', httpStatus: 403 } as const;
            execute.mockResolvedValueOnce(MachineServicesDetailResultV1Schema.parse({ ...detail,
                service: { ...detail.service, unavailableReason: 'denied', failureCause } }));
            await expect(service!.read({ sourceInstanceId: 'health:subject', checkIds: ['tcp'] }))
                .rejects.toMatchObject({ code: 'denied', data: { failureCause } });
            execute.mockResolvedValueOnce(MachineServicesDetailResultV1Schema.parse({ kind: 'unavailable', reason: 'unsupported' }));
            await expect(service!.read({ sourceInstanceId: 'health:subject', checkIds: ['tcp'] }))
                .rejects.toMatchObject({ code: 'unsupported' });
            execute.mockResolvedValueOnce({ kind: 'approval_request_created', artifactId: 'approval', actionId: 'machines.services.detail' });
            await expect(service!.read({ sourceInstanceId: 'health:subject', checkIds: ['tcp'] }))
                .rejects.toMatchObject({ code: 'service_unavailable' });
            const remote = await adopted(sourceConfig, 'outside-observer');
            const remoteHost = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server', resolveAdoptedDefinitionSet: () => remote.owner,
                readObserver: () => remote.observer, now: () => 2200, readHeartbeatReceipt: receipts,
                openDomainArtifact: async () => null }).bind(remote.seed, { actions, http });
            // Another computer never reads its own loopback in place of the service's; the other two are read there.
            expect(await remoteHost!.read({ sourceInstanceId: 'health:subject', checkIds: ['tcp', 'dns', 'heartbeat'] }))
                .toMatchObject([{ checkId: 'tcp', result: { status: 'unknown', cause: { reason: 'health_check_subject_mismatch' } } },
                    { checkId: 'dns', result: { status: 'up' } }, { checkId: 'heartbeat', result: { status: 'up' } }]);
            expect(connections).toBe(1);
            expect(dns).toHaveBeenCalledTimes(2);
            expect(receipts).toHaveBeenCalledTimes(2);
        } finally {
            dns.mockRestore();
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });
});
