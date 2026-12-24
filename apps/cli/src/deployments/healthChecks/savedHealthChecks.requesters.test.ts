import { afterEach, expect, it, vi } from 'vitest';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { AutomationTriggerIdSchema, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createAutomationEventAdoptedDefinitionSetHostV1 } from '@/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost';
import { resolveRequesterPluginEventPublication } from '@/plugins/runtime/automations/requesterAutomationEventPublication';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import { createCurrentDomainEdgeObservation } from './currentDomainEdgeObservation';
import { createSavedHealthChecksHost } from './savedHealthChecks';

// Home's two answers: which checks an Account saved, and how that Account stores them.
const home = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost', async importOriginal => ({
    ...await importOriginal<object>(), createAutomationEventStoredDefinitionsHttpTransportV1: () => ({ read: home.list }),
}));
const plainAccount = { mode: 'plain', version: 1, signingKeyFingerprint: 'aemk1_signing', contentKeyFingerprint: null,
    updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } as const;
vi.mock('@/api/client/accountEncryptionCurrentnessObservation', async importOriginal => ({
    ...await importOriginal<object>(), readAccountEncryptionCurrentnessForRead: async () => plainAccount,
}));

const retired = new AbortController();
afterEach(() => { home.list.mockReset(); });

/** The installed Account and a guest each saved a check of the same Domain on the same Machine. */
async function twoAccounts() {
    const observer = { machineId: 'controller', installationId: 'installation' };
    const caller = { pluginId: SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1.pluginId, machineId: observer.machineId, materializationId: 'installed' };
    const environment = createDeploymentEnvironmentHeaderV1({ controllerMachineId: observer.machineId });
    const targetLink = createDeploymentTargetLinkHeaderV1({ id: environment.runtimeTargetLinkId, environmentId: environment.id,
        machines: [observer.machineId], members: [{ ...observer, state: 'active' }] });
    const content = { contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const placement = { serverId: environment.serverId, accountId: 'owner', environmentId: environment.id, targetLinkId: targetLink.id,
        domainId: 'domain', ...observer, actionOperationId: 'add', requestId: 'request', nativeServer: 'happier_private' };
    const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'domain', environmentId: environment.id, targetLinkId: targetLink.id,
        revision: 1, state: 'active', createdByAccountId: 'owner', ...content, createdAtMs: 1, updatedAtMs: 1,
        placements: [{ placement, content, desired: true, listener: 'privateOrigin', dockerEngineId: 'docker' }] });
    const body = JSON.stringify({ hostname: 'app.example.test', target: { service: 'web', containerPort: 3000 },
        healthCheck: { path: '/ready', expectStatus: 204 }, privatePlacementBindings: [{ ...observer, nativeServer: 'happier_private',
            dockerEngineId: 'docker', binding: { interfaceName: 'overlay0', sourceRanges: ['100.64.0.0/10'], exposure: {
                requirementId: 'caddy-origin', exposure: 'privateNetwork', providerId: 'tailnet', networkIdentity: 'overlay',
                hostAddress: '100.70.0.2', hostPort: 9481, protocol: 'tcp' } } }] });
    const eventRef = { pluginId: caller.pluginId, localId: 'health-status' };
    const saved = (account: string) => {
        const binding = { v: 1 as const, automationId: `automation-${account}`, triggerId: AutomationTriggerIdSchema.parse(`trigger-${account}`), triggerRevision: 1,
            triggerKind: 'pluginEvent' as const, eventRef, sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('11111111-1111-4111-8111-111111111111') };
        return { kind: 'page', revision: account === 'owner' ? '1' : '2', nextCursor: null, definitions: [{ automationId: binding.automationId,
            triggerId: binding.triggerId, triggerRevision: 1, eventRef, sourceSelectorId: binding.sourceSelectorId, sourceContractVersion: 1,
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller }, payloadSchema: { type: 'object' },
            storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding, definition: { v: 1,
                sourceInstanceId: 'health:environment', displayLabel: 'Domain health', filter: null, maximumObservationAgeMs: null,
                sourceConfig: { v: 1, subject: { kind: 'environment', environmentId: environment.id }, checks: [{ checkId: domain.id,
                    kind: { pluginId: caller.pluginId, localId: 'http' }, config: {}, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 2,
                    binding: { kind: 'environmentHealth', domainId: domain.id, targetLinkId: targetLink.id } }] } } }) }],
            eventDeclarationRelease: { release: { pluginId: caller.pluginId, version: '0.0.0' }, archiveDigestSha256: `sha256:${'a'.repeat(64)}` } };
    };
    const sourceCustody = { kind: 'managed' as const, immutableGenerationId: 'generation', installSource: 'archive' as const };
    const current = async () => true;
    const installed = createAutomationEventAdoptedDefinitionSetHostV1({ credentials: { token: 'owner', encryption: null }, caller,
        occurrenceId: 'occurrence', sourceCustody, transport: { kind: 'checkpointedPull' }, occurrenceSignal: retired.signal,
        isOccurrenceCurrent: () => true, revalidateCallerMaterialization: current, revalidateCallerOccurrence: current,
        resolveAccountEncryptionCurrentness: async () => plainAccount, resolveAccountEncryptionMaterial: async () => null,
        readStoredDefinitions: async () => saved('owner') as never });
    expect(await installed.refresh()).toEqual({ kind: 'adopted', revision: '1' });

    const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admission', binding: { accountId: 'guest',
        custodianAccountId: 'owner', actionId: ACTION_INVOKE_ACTION_ID_V1, accountEncryptionMode: 'plain',
        contributedActionId: formatQualifiedPluginActionId(SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1),
        authentication: { kind: 'account', tokenEpoch: 1 }, ...observer, serverIdentityId: environment.serverId,
        target: { kind: 'machine', machineId: observer.machineId }, requestId: 'pass', requestEnvelopeDigest: 'a'.repeat(43) } });
    const authorization = { ...signed, requesterAccountProjection: { [requesterActionContext]: { authorization: signed,
        credentials: { token: 'guest', encryption: null }, serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: current } } } as never;
    home.list.mockResolvedValue(saved('guest'));
    const publisher = await resolveRequesterPluginEventPublication({ context: { externalActionExecutionAuthorization: authorization } as never,
        caller: { pluginId: caller.pluginId, contributionLocalId: SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1.localId,
            occurrenceId: 'occurrence', sourceCustody, materialization: caller } as never,
        publisherCredentials: { token: 'owner' }, revalidateCallerMaterialization: current, revalidateCallerOccurrence: current,
        signal: retired.signal });
    expect(await publisher?.definitionSet.refresh()).toEqual({ kind: 'adopted', revision: '2' });

    const currentDomain = createCurrentDomainEdgeObservation();
    const readPrivateOrigin = vi.fn<NonNullable<Parameters<typeof createSavedHealthChecksHost>[0]['readPrivateOrigin']>>(
        async () => ({ status: 503, headers: {} }));
    const document = { artifactId: content.contentArtifactId, body, header: { kind: 'deployment-domain.v1' },
        revision: { headerVersion: 1, bodyVersion: 1 } };
    const host = createSavedHealthChecksHost({ serverId: 'profile', homeServerIdentityId: environment.serverId, sourceAccountId: 'owner',
        resolveAdoptedDefinitionSet: () => installed, readObserver: () => observer, now: () => 2000, readPrivateOrigin,
        openDomainArtifact: async () => document as never,
        openDomainArtifacts: async ids => ids.map(() => ({ status: 'fulfilled', value: document as never })),
        onDomainResult: value => currentDomain.publish(value) });
    const services = { actions: { execute: async (id: string) => id === 'deployments.environments.get'
        ? { ok: true, environment, targetLinks: [targetLink] }
        : { ok: true, environmentId: environment.id, revision: environment.revision, domains: [domain], nextCursor: null } } as unknown as ActionsService,
        http: { requestStream: async (request: { url: string }) => ({ status: 204, finalUrl: request.url, headers: {},
            chunks: (async function* () {})(), dispose: async () => {} }) } as unknown as HttpService };
    const seed: PluginInvocationServicesSeed = { plugin: { id: caller.pluginId, version: '0.0.0' },
        contribution: { id: 'health-observer', qualifiedId: `${caller.pluginId}/backgroundServices/health-observer` },
        occurrenceId: 'occurrence', sourceCustody, correlationId: 'correlation', surface: 'background', signal: retired.signal,
        retirementSignal: retired.signal, resolveCurrentPluginMaterializationRef: () => caller, isOccurrenceCurrent: () => true };
    const read = (extra: Partial<PluginInvocationServicesSeed>) =>
        host.bind({ ...seed, ...extra }, services)!.read({ sourceInstanceId: 'health:environment', checkIds: [domain.id] });
    return { readPrivateOrigin, owner: () => read({}),
        guest: () => read({ surface: 'cli', admittedRequesterAccountId: 'guest',
            approvalContext: { externalActionExecutionAuthorization: authorization } as never }),
        members: () => currentDomain.readAggregateObservations(environment.id, targetLink.id)
            .filter(value => value.source.kind === 'privateProbe').map(value => value.status) };
}

it('counts each Account\'s failures of one Domain on their own until both reach their threshold', async () => {
    const f = await twoAccounts();
    await f.owner(); await f.guest();
    await expect.poll(f.members).toEqual(['unknown', 'unknown']);
    await f.owner(); await f.guest();
    await expect.poll(f.members).toEqual(['down', 'down']);
});

it.each(['owner', 'guest'] as const)('leaves the running private read of the %s alone when the other person\'s pass starts', async first => {
    const f = await twoAccounts();
    const answer = Promise.withResolvers<void>();
    let ended: AbortSignal | undefined;
    f.readPrivateOrigin.mockImplementationOnce(async ({ signal }) => {
        ended = signal;
        await answer.promise;
        return { status: 204, headers: {} };
    });
    await f[first]();
    await f[first === 'owner' ? 'guest' : 'owner']();
    await expect.poll(f.members).toEqual(['unknown']);
    expect(ended?.aborted).toBe(false);
    answer.resolve();
    await expect.poll(() => f.members().toSorted()).toEqual(['unknown', 'up']);
});
