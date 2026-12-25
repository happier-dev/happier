import { describe, expect, it, vi } from 'vitest';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { HealthCheckSourceConfigV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
    type AutomationEventStoredDefinitionProjectionV1,
} from '@happier-dev/protocol';
import { DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { HealthCheckResultV1Schema } from '@happier-dev/protocol/deployments/healthCheckV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createAutomationEventAdoptedDefinitionSetHostV1 } from '@/plugins/runtime/automations/automationEventAdoptedDefinitionSetHost';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import { createSavedHealthChecksHost } from './savedHealthChecks';
import { createCurrentDomainEdgeObservation } from './currentDomainEdgeObservation';

async function createAdoptedFixture(sourceConfig: HealthCheckSourceConfigV1, observerMachineId = 'controller') {
    const caller = { pluginId: 'happier.machine.services', machineId: observerMachineId, materializationId: 'installed' };
    const abort = new AbortController();
    const invocationAbort = new AbortController();
    const eventRef = { pluginId: caller.pluginId, localId: 'health-status' };
    const binding = {
        v: 1 as const,
        automationId: 'automation',
        triggerId: AutomationTriggerIdSchema.parse('trigger'),
        triggerRevision: 1,
        triggerKind: 'pluginEvent' as const,
        eventRef,
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('11111111-1111-4111-8111-111111111111'),
    };
    const stored: AutomationEventStoredDefinitionProjectionV1 = {
        automationId: binding.automationId,
        triggerId: binding.triggerId,
        triggerRevision: 1,
        eventRef,
        sourceSelectorId: binding.sourceSelectorId,
        sourceContractVersion: 1,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
        payloadSchema: { type: 'object' },
        storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'plain',
            binding,
            definition: {
                v: 1,
                sourceInstanceId: 'health:env-1',
                sourceConfig,
                displayLabel: 'Domain certificate checks',
                filter: null,
                maximumObservationAgeMs: null,
            },
        }),
    };
    const sourceCustody = { kind: 'managed' as const, immutableGenerationId: 'generation', installSource: 'archive' as const };
    const owner = createAutomationEventAdoptedDefinitionSetHostV1({
        credentials: { token: 'fixture-token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
        caller,
        occurrenceId: 'occurrence',
        sourceCustody,
        transport: { kind: 'checkpointedPull' },
        occurrenceSignal: abort.signal,
        isOccurrenceCurrent: () => true,
        revalidateCallerMaterialization: async () => true,
        revalidateCallerOccurrence: async () => true,
        resolveAccountEncryptionCurrentness: async () => ({
            mode: 'plain',
            version: 1,
            signingKeyFingerprint: 'aemk1_signing',
            contentKeyFingerprint: null,
            updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        }),
        resolveAccountEncryptionMaterial: async () => null,
        readStoredDefinitions: vi.fn(async () => ({
            kind: 'page',
            revision: '1',
            definitions: [stored],
            nextCursor: null,
            eventDeclarationRelease: {
                release: { pluginId: caller.pluginId, version: '0.0.0' },
                archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
            },
        })),
    });
    expect(await owner.refresh()).toEqual({ kind: 'adopted', revision: '1' });
    const seed: PluginInvocationServicesSeed = {
        plugin: { id: caller.pluginId, version: '0.0.0' },
        contribution: { id: 'health-observer', qualifiedId: `${caller.pluginId}/backgroundServices/health-observer` },
        occurrenceId: 'occurrence',
        sourceCustody,
        correlationId: 'correlation',
        surface: 'background',
        signal: invocationAbort.signal,
        retirementSignal: abort.signal,
        resolveCurrentPluginMaterializationRef: () => caller,
        isOccurrenceCurrent: () => true,
    };
    return { seed, owner, abort, invocationAbort, observer: { machineId: observerMachineId, installationId: 'controller-installation' } };
}

function createDomainFixture(options?: Readonly<{ tlsKind?: 'managed' | 'custom'; withPublicPlacement?: boolean }>) {
    const tlsKind = options?.tlsKind ?? 'managed';
    const withPublicPlacement = options?.withPublicPlacement ?? true;
    const targetLink = createDeploymentTargetLinkHeaderV1({
        id: 'link-1',
        environmentId: 'env-1',
        targetKind: 'ownServer',
        machines: ['edge'],
        members: [{ machineId: 'edge', installationId: 'edge-installation', state: 'active' }],
    });
    const environment = createDeploymentEnvironmentHeaderV1({
        id: 'env-1',
        serverId: 'home-1',
        controllerMachineId: 'controller',
        runtimeTargetLinkId: targetLink.id,
        ingress: { kind: 'edgeCaddy', edgeMachineId: 'edge' },
    });
    const detail = {
        ok: true as const,
        environment,
        targetLinks: [targetLink],
    };
    const contentRef = { contentArtifactId: 'domain-art-1', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const domain = DeploymentDomainHeaderV1Schema.parse({
        v: 1,
        id: 'dom-1',
        environmentId: 'env-1',
        targetLinkId: targetLink.id,
        revision: 3,
        state: 'active',
        ...contentRef,
        createdByAccountId: 'acct-1',
        createdAtMs: 1,
        updatedAtMs: 1,
        ...(withPublicPlacement ? {
            placements: [{
                desired: true,
                listener: 'public',
                dockerEngineId: 'edge-engine',
                content: contentRef,
                placement: {
                    serverId: 'home-1',
                    accountId: 'acct-1',
                    environmentId: 'env-1',
                    targetLinkId: targetLink.id,
                    domainId: 'dom-1',
                    machineId: 'edge',
                    installationId: 'edge-installation',
                    actionOperationId: 'op-1',
                    requestId: 'req-1',
                    nativeServer: 'happier_public',
                },
            }],
        } : {}),
    });
    const domainContent = {
        hostname: 'app.example.test',
        target: { service: 'web', containerPort: 8080 },
        healthCheck: { path: '/' },
        tls: tlsKind === 'custom' ? { kind: 'custom' } : { kind: 'managed' },
    };
    const artifact = {
        artifactId: domain.contentArtifactId,
        header: { kind: 'deployment-domain.v1', title: 'App' },
        body: JSON.stringify(domainContent),
        revision: { headerVersion: domain.contentHeaderVersion, bodyVersion: domain.contentBodyVersion },
    };
    return { detail, targetLink, domain, artifact };
}

const servedLeaf = {
    fingerprint256: 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
    notBefore: 1797400000000,
    notAfter: 1798000000000,
};

const certSourceConfig: HealthCheckSourceConfigV1 = {
    v: 1,
    subject: { kind: 'environment', environmentId: 'env-1' },
    checks: [{
        checkId: 'cert-1',
        kind: { pluginId: 'happier.machine.services', localId: 'certificate' },
        binding: { kind: 'domain', targetLinkId: 'link-1', domainId: 'dom-1', condition: 'certificate_renewal_failed' },
        config: {},
        periodMs: 60_000,
        consecutiveFailuresBeforeAlerting: 1,
    }],
};

describe('DC-11 saved certificate health-check certificateRenewal producer', () => {
    it('populates certificateRenewal from native verify while preserving served status, observedAt, leaf, and outside vantage', async () => {
        const now = 1797421210500;
        const { seed, owner, observer } = await createAdoptedFixture(certSourceConfig, 'controller');
        const { detail, domain, artifact } = createDomainFixture();
        const renewalFailure = {
            kind: 'observed' as const,
            observedAt: 1797421210213,
            lastAttemptAt: 1797421208974,
            failureCode: 'certificate_renewal_failed' as const,
            currentLeaf: {
                fingerprint256: servedLeaf.fingerprint256,
                notBefore: servedLeaf.notBefore,
                notAfter: servedLeaf.notAfter,
            },
        };
        const execute = vi.fn(async (actionId: string, actionInput: unknown) => {
            if (actionId === 'deployments.environments.get') return detail;
            if (actionId === 'deployments.domains.list') {
                return { ok: true, environmentId: 'env-1', revision: detail.environment.revision, domains: [domain], nextCursor: null };
            }
            if (actionId === DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1) {
                expect(actionInput).toMatchObject({
                    serverId: 'home-1',
                    environmentId: 'env-1',
                    domainId: 'dom-1',
                    expectedRevision: detail.environment.revision,
                    expectedDomainRevision: domain.revision,
                    projection: 'certificateRenewal',
                });
                return { ok: true, environmentId: 'env-1', revision: detail.environment.revision, domain, certificateRenewal: renewalFailure };
            }
            throw new Error(`Unexpected action ${actionId}`);
        });
        const http: HttpService = {
            request: vi.fn(async () => ({
                status: 200,
                finalUrl: 'https://app.example.test/',
                headers: {},
                body: new Uint8Array(),
                tlsPeer: { url: 'https://app.example.test/', ...servedLeaf },
            })),
            requestStream: vi.fn(),
            prepareRead: vi.fn(),
            openWebSocket: vi.fn(),
        };
        const published: unknown[] = [];
        const host = createSavedHealthChecksHost({
            serverId: 'local',
            homeServerIdentityId: 'home-1',
            resolveAdoptedDefinitionSet: () => owner,
            readObserver: () => observer,
            openDomainArtifact: async () => artifact as never,
            onDomainResult: entry => { published.push(entry); },
            now: () => now,
        });
        const service = host.bind(seed, { actions: { execute } as unknown as ActionsService, http })!;
        const [item] = await service.read({ sourceInstanceId: 'health:env-1', checkIds: ['cert-1'] });
        const parsed = HealthCheckResultV1Schema.parse(item.result);

        expect(parsed.status).toBe('up');
        expect(parsed.observedAt).toBe(now);
        expect(parsed.cause).toMatchObject({
            kind: 'certificate',
            vantage: 'outside',
            observerMachineId: 'controller',
            fingerprint256: servedLeaf.fingerprint256,
            notBefore: servedLeaf.notBefore,
            notAfter: servedLeaf.notAfter,
        });
        expect(parsed.certificateRenewal).toEqual(renewalFailure);
        expect(published).toHaveLength(1);
        expect((published[0] as { result: unknown }).result).toEqual(parsed);
    });

    it('does not suppress a valid served certificate observation when native renewal returns a refusal or transport error', async () => {
        const now = 1797421210500;
        const { seed, owner, observer } = await createAdoptedFixture(certSourceConfig, 'controller');
        const { detail, domain, artifact } = createDomainFixture();
        const execute = vi.fn()
            .mockImplementationOnce(async () => detail)
            .mockImplementationOnce(async () => ({ ok: true, environmentId: 'env-1', revision: detail.environment.revision, domains: [domain], nextCursor: null }))
            .mockImplementationOnce(async () => ({ ok: false, error: 'deployment_unavailable' }))
            .mockImplementationOnce(async () => detail)
            .mockImplementationOnce(async () => ({ ok: true, environmentId: 'env-1', revision: detail.environment.revision, domains: [domain], nextCursor: null }))
            .mockImplementationOnce(async () => {
                throw new PluginError({ code: 'deployment_unavailable', message: 'edge offline', retryable: false });
            });
        const http: HttpService = {
            request: vi.fn(async () => ({
                status: 200,
                finalUrl: 'https://app.example.test/',
                headers: {},
                body: new Uint8Array(),
                tlsPeer: { url: 'https://app.example.test/', ...servedLeaf },
            })),
            requestStream: vi.fn(),
            prepareRead: vi.fn(),
            openWebSocket: vi.fn(),
        };
        const host = createSavedHealthChecksHost({
            serverId: 'local',
            homeServerIdentityId: 'home-1',
            resolveAdoptedDefinitionSet: () => owner,
            readObserver: () => observer,
            openDomainArtifact: async () => artifact as never,
            now: () => now,
        });
        const service = host.bind(seed, { actions: { execute } as unknown as ActionsService, http })!;

        const [afterRefusal] = await service.read({ sourceInstanceId: 'health:env-1', checkIds: ['cert-1'] });
        expect(HealthCheckResultV1Schema.parse(afterRefusal.result)).toMatchObject({
            status: 'up',
            observedAt: now,
            cause: { vantage: 'outside', fingerprint256: servedLeaf.fingerprint256 },
            certificateRenewal: { kind: 'unknown', errorCode: 'deployment_unavailable' },
        });

        const [afterThrow] = await service.read({ sourceInstanceId: 'health:env-1', checkIds: ['cert-1'] });
        expect(HealthCheckResultV1Schema.parse(afterThrow.result)).toMatchObject({
            status: 'up',
            observedAt: now,
            cause: { vantage: 'outside', fingerprint256: servedLeaf.fingerprint256 },
            certificateRenewal: { kind: 'unknown', errorCode: 'deployment_unavailable' },
        });
    });

    it('stops publication when cancelled during native renewal observation', async () => {
        const { seed, owner, observer } = await createAdoptedFixture(certSourceConfig, 'controller');
        const { detail, domain, artifact } = createDomainFixture();
        const abort = new AbortController();
        const execute = vi.fn(async (actionId: string) => {
            if (actionId === 'deployments.environments.get') return detail;
            if (actionId === 'deployments.domains.list') {
                return { ok: true, environmentId: 'env-1', revision: detail.environment.revision, domains: [domain], nextCursor: null };
            }
            if (actionId === DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1) {
                abort.abort(new DOMException('cancelled', 'AbortError'));
                throw new DOMException('cancelled', 'AbortError');
            }
            throw new Error(`Unexpected action ${actionId}`);
        });
        const http: HttpService = {
            request: vi.fn(async () => ({
                status: 200,
                finalUrl: 'https://app.example.test/',
                headers: {},
                body: new Uint8Array(),
                tlsPeer: { url: 'https://app.example.test/', ...servedLeaf },
            })),
            requestStream: vi.fn(),
            prepareRead: vi.fn(),
            openWebSocket: vi.fn(),
        };
        const onDomainResult = vi.fn();
        const host = createSavedHealthChecksHost({
            serverId: 'local',
            homeServerIdentityId: 'home-1',
            resolveAdoptedDefinitionSet: () => owner,
            readObserver: () => observer,
            openDomainArtifact: async () => artifact as never,
            onDomainResult,
            now: () => 1797421210500,
        });
        const service = host.bind(seed, { actions: { execute } as unknown as ActionsService, http })!;
        await expect(service.read({ sourceInstanceId: 'health:env-1', checkIds: ['cert-1'] }, { signal: abort.signal }))
            .rejects.toThrow();
        expect(onDomainResult).not.toHaveBeenCalled();
    });

    it('omits certificateRenewal and skips verify for custom TLS or non-public-placement domains', async () => {
        const { seed, owner, observer } = await createAdoptedFixture(certSourceConfig, 'controller');
        const customFixture = createDomainFixture({ tlsKind: 'custom', withPublicPlacement: true });
        const execute = vi.fn(async (actionId: string) => {
            if (actionId === 'deployments.environments.get') return customFixture.detail;
            if (actionId === 'deployments.domains.list') {
                return { ok: true, environmentId: 'env-1', revision: customFixture.detail.environment.revision, domains: [customFixture.domain], nextCursor: null };
            }
            throw new Error(`Unexpected action ${actionId}`);
        });
        const http: HttpService = {
            request: vi.fn(async () => ({
                status: 200,
                finalUrl: 'https://app.example.test/',
                headers: {},
                body: new Uint8Array(),
                tlsPeer: { url: 'https://app.example.test/', ...servedLeaf },
            })),
            requestStream: vi.fn(),
            prepareRead: vi.fn(),
            openWebSocket: vi.fn(),
        };
        const host = createSavedHealthChecksHost({
            serverId: 'local',
            homeServerIdentityId: 'home-1',
            resolveAdoptedDefinitionSet: () => owner,
            readObserver: () => observer,
            openDomainArtifact: async () => customFixture.artifact as never,
            now: () => 1797421210500,
        });
        const service = host.bind(seed, { actions: { execute } as unknown as ActionsService, http })!;
        const [item] = await service.read({ sourceInstanceId: 'health:env-1', checkIds: ['cert-1'] });
        const parsed = HealthCheckResultV1Schema.parse(item.result);
        expect(parsed.status).toBe('up');
        expect(parsed.certificateRenewal).toBeUndefined();
        expect(execute).not.toHaveBeenCalledWith(DEPLOYMENT_DOMAIN_VERIFY_ACTION_ID_V1, expect.anything(), expect.anything());
    });

    it('ignores certificateRenewal.observedAt ticks in currentDomainEdgeObservation while emitting semantic renewal changes', () => {
        const { detail, targetLink, domain } = createDomainFixture();
        const store = createCurrentDomainEdgeObservation();
        const callback = vi.fn();
        store.subscribe(callback, { environmentId: 'env-1', targetLinkId: targetLink.id, domainIds: ['dom-1'] });
        const caller = { pluginId: 'happier.machine.services', machineId: 'controller', materializationId: 'installed' };
        const basePublish = {
            sourceInstanceId: 'health:env-1',
            sourceRevision: '1',
            checkId: 'cert-1',
            kind: 'certificate' as const,
            caller,
            occurrenceId: 'occ-1',
            check: certSourceConfig.checks[0]!,
            environment: detail.environment,
            targetLink,
            domain,
            observer: { machineId: 'controller' },
            tlsKind: 'managed' as const,
        };
        const baseResult = HealthCheckResultV1Schema.parse({
            status: 'up',
            observedAt: 1797421210500,
            cause: { kind: 'certificate', vantage: 'outside', observerMachineId: 'controller', ...servedLeaf },
            evidence: {
                v: 1,
                items: [{
                    source: { kind: 'alert', label: 'certificate' },
                    author: { kind: 'process' },
                    text: 'Served certificate observed.',
                }],
            },
            certificateRenewal: {
                kind: 'observed',
                observedAt: 1797421210200,
                lastAttemptAt: 1797421208974,
                failureCode: 'certificate_renewal_failed',
                currentLeaf: servedLeaf,
            },
        });
        store.publish({ ...basePublish, result: baseResult });
        expect(callback).toHaveBeenCalledTimes(1);

        // Same semantic renewal, only observedAt ticks forward -> no spurious emit.
        store.publish({
            ...basePublish,
            result: {
                ...baseResult,
                observedAt: 1797421270500,
                certificateRenewal: { ...baseResult.certificateRenewal!, kind: 'observed', observedAt: 1797421270200, lastAttemptAt: 1797421208974, failureCode: 'certificate_renewal_failed', currentLeaf: servedLeaf },
            },
        });
        expect(callback).toHaveBeenCalledTimes(1);

        // Renewal recovers (failureCode -> null, newer lastAttemptAt) -> emits!
        store.publish({
            ...basePublish,
            result: {
                ...baseResult,
                observedAt: 1797421330500,
                certificateRenewal: {
                    kind: 'observed',
                    observedAt: 1797421330200,
                    lastAttemptAt: 1797421329000,
                    failureCode: null,
                    currentLeaf: servedLeaf,
                },
            },
        });
        expect(callback).toHaveBeenCalledTimes(2);
    });
});
