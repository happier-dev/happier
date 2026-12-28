import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema, projectDeploymentNativeAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { DeploymentDomainTransitionInputV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { createOwnServerDomainActions, prepareOwnServerMembershipDomainReviewedChildren, prepareOwnServerTeardownDomainReviewedChildren } from './ownServerDomainActions';
import { createActionExecutor, createDeploymentApprovalScopeResolverV1, DeploymentActionInputSchemasV1, type ActionExecutorDeps } from '@happier-dev/protocol';
import { readSignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { DeploymentDomainContentV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';

import * as installationStore from '@/daemon/identity/store';
import { createDeploymentProviderDomainSettlementForHost } from '../contributedDomainActionsForHost';

const unexpected = async (): Promise<never> => { throw new Error('Provider Domain retirement must not reach this port'); };

const domainSettlementScenarios = ['saved', 'rolled back', 'ambiguous timeout'] as const;
type DomainSettlementScenario = typeof domainSettlementScenarios[number];

function domainSettlementResponse(scenario: DomainSettlementScenario, saved: unknown) {
    return scenario === 'saved' ? { status: 200, data: saved } : {
        status: 503,
        data: { error: 'database_transaction_timeout', statusCode: 503,
            ...(scenario === 'rolled back' ? { transactionOutcome: 'rolled_back' } : {}) },
    };
}

function expectDomainSettlementRefusal(result: unknown, scenario: Exclude<DomainSettlementScenario, 'saved'>) {
    expect(result).toMatchObject({ ok: false, effectAttempted: true,
        errorCode: scenario === 'rolled back' ? 'database_transaction_timeout' : 'outcome_unknown',
        failureCause: { phase: 'home.database.transaction', errorCode: 'database_transaction_timeout', httpStatus: 503 },
        details: { environmentId: 'environment', domainId: 'domain' } });
    if (scenario === 'rolled back') {
        expect(result).toMatchObject({ details: { requiredFact: 'transaction_commit', remedy: expect.stringMatching(/retry|try again/i) } });
    } else {
        expect(result).not.toMatchObject({ details: { remedy: expect.stringMatching(/retry|try again/i) } });
    }
}

it.each(domainSettlementScenarios)('settles the Tailscale HTTPS address through the provider transition: %s', async scenario => {
    const reference = { contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const machine = { machineId: 'machine', installationId: 'installed' };
    const provider = { kind: 'builtin' as const, id: 'tailscaleServe' as const };
    const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'domain', environmentId: 'environment', targetLinkId: 'link',
        state: 'pending', revision: 1, ...reference, createdAtMs: 1, updatedAtMs: 1, createdByAccountId: 'owner', provider: true, placements: [],
        providerPlacement: { serverId: 'home', accountId: 'owner', environmentId: 'environment', targetLinkId: 'link', domainId: 'domain',
            controller: machine, workload: machine, actionOperationId: 'operation', requestId: 'request' } });
    const content = { hostname: null, target: { service: 'web', containerPort: 3000 },
        ingress: { provider, config: { machineId: machine.machineId }, credentialRefs: [] } };
    const artifact = { artifactId: reference.contentArtifactId, header: { kind: 'deployment-domain.v1', title: 'App' },
        revision: { headerVersion: 1, bodyVersion: 1 }, body: JSON.stringify(content) };
    const installation = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1,
        installationId: machine.installationId, publicKey: Buffer.alloc(32).toString('base64url'),
        privateKey: Buffer.alloc(64, 7).toString('base64url'), createdAt: 1 });
    const transition = vi.spyOn(axios, 'request').mockResolvedValue(domainSettlementResponse(scenario,
        { ok: true, environmentId: 'environment', revision: 1, domain: { ...domain, state: 'active', revision: 2 } }));
    let saved: Record<string, unknown> | undefined;
    const settleProviderDomain = createDeploymentProviderDomainSettlementForHost({ machineId: machine.machineId,
        serverHttpBaseUrl: 'https://home.test', headers: async () => ({}), artifacts: { readForUpdate: async () => ({ artifact,
            prepareJsonUpdate: async (update: { body: string }) => {
                saved = JSON.parse(update.body);
                return { ok: true, mutation: { body: 'sealed', expectedBodyVersion: 1, expectedHeaderVersion: 1 },
                    assertCurrent: async () => {}, afterCommit: async () => {} };
            } }) as never } });
    try {
        const actions = createOwnServerDomainActions({ serverId: 'home', machineId: machine.machineId,
            serverHttpBaseUrl: 'https://home.test', credentials: { token: 'fixture', encryption: null },
            storage: async () => ({ ok: true, environmentId: 'environment', revision: 1, domain }),
            open: async () => artifact, readEnvironment: unexpected, readReceipt: unexpected, readInstallation: unexpected,
            createContent: unexpected, persistPreparedContent: unexpected, headers: async () => ({}), settleProviderDomain,
            dispatch: async () => ({ kind: 'ready', route: { provider, url: 'https://home.tailnet.ts.net:24430',
                audience: 'tailnet', testOnly: false } }),
        });
        const result = await actions('deployments.domains.verify', { serverId: 'home', environmentId: 'environment', domainId: 'domain',
            expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'verify' }, {});
        if (scenario === 'saved') expect(result).toMatchObject({ ok: true, domain: { state: 'active' } });
        else expectDomainSettlementRefusal(result, scenario);
        expect(DeploymentDomainContentV1Schema.parse(saved)).toMatchObject({ hostname: 'home.tailnet.ts.net:24430',
            providerObservation: { state: 'active' }, temporaryProviderObservation: { audience: 'tailnet' } });
    } finally { transition.mockRestore(); installation.mockRestore(); }
});

it.each(domainSettlementScenarios)('settles native Verify and keeps DNS operands out of the Home transition: %s', async scenario => {
    const content = { contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const input = { serverId: 'home', environmentId: 'environment', domainId: 'domain',
        expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'verify' };
    const placement = { serverId: input.serverId, environmentId: input.environmentId, domainId: input.domainId,
        targetLinkId: 'link', accountId: 'owner', machineId: 'machine',
        installationId: 'installed', actionOperationId: 'operation', requestId: 'request', nativeServer: 'happier_public' };
    const capture = { desired: true, listener: 'public' as const, dockerEngineId: 'engine', content, placement };
    const domain = DeploymentDomainHeaderV1Schema.parse({
        v: 1, id: input.domainId, environmentId: input.environmentId, targetLinkId: 'link', state: 'active',
        revision: 1, ...content, createdAtMs: 1, updatedAtMs: 1, createdByAccountId: 'owner', placements: [capture],
    });
    const dnsComparison = { expectedIpv4: '93.184.216.34', answered: { A: ['192.0.2.1'], AAAA: [] } };
    const settled = { ...domain, state: 'warning' as const, revision: 2 };
    const transition = vi.spyOn(axios, 'request').mockImplementation(async request => {
        const body = DeploymentDomainTransitionInputV1Schema.parse(request?.data);
        expect(body.observations[0]).toMatchObject({ capture, state: 'warning' });
        expect(JSON.stringify(body)).not.toMatch(/93\.184\.216\.34|192\.0\.2\.1/);
        return domainSettlementResponse(scenario, { ok: true, environmentId: input.environmentId, revision: 1, domain: settled });
    });
    try {
        const actions = createOwnServerDomainActions({ serverId: input.serverId, machineId: 'machine',
            serverHttpBaseUrl: 'https://home.test', credentials: { token: 'fixture', encryption: null },
            storage: async () => ({ ok: true, environmentId: input.environmentId, revision: 1, domain }),
            open: async () => ({ artifactId: content.contentArtifactId, header: { kind: 'deployment-domain.v1', title: 'App' },
                revision: { headerVersion: 1, bodyVersion: 1 }, body: JSON.stringify({
                    hostname: 'app.example.test', target: { service: 'web', containerPort: 3000 },
                }) }),
            readEnvironment: unexpected, readReceipt: unexpected, readInstallation: unexpected,
            createContent: unexpected, persistPreparedContent: unexpected, headers: async () => ({}),
            async dispatch(job) {
                if (job.kind !== 'domain') return unexpected();
                return { capture: job.capture, state: 'warning', dnsComparison,
                    proof: { version: 1, algorithm: 'ed25519', signature: Buffer.alloc(64).toString('base64url') } };
            },
        });
        const result = await actions('deployments.domains.verify', input, {});
        if (scenario === 'saved') expect(result).toMatchObject({ ok: true, domain: settled, dnsComparison });
        else expectDomainSettlementRefusal(result, scenario);
        expect(transition).toHaveBeenCalledOnce();
    } finally { transition.mockRestore(); }
});

it('reads certificate renewal from the captured public Caddy without writing a Domain transition', async () => {
    const content = { contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const input = { serverId: 'home', environmentId: 'environment', domainId: 'domain',
        expectedRevision: 1, expectedDomainRevision: 1, requestKey: 'saved-certificate',
        projection: 'certificateRenewal' as const };
    const placement = { serverId: input.serverId, environmentId: input.environmentId, domainId: input.domainId,
        targetLinkId: 'link', accountId: 'owner', machineId: 'edge', installationId: 'edge-installation',
        actionOperationId: 'operation', requestId: 'request', nativeServer: 'happier_public' };
    const capture = { desired: true, listener: 'public' as const, dockerEngineId: 'edge-engine', content, placement };
    const origin = { ...capture, listener: 'privateOrigin' as const,
        placement: { ...placement, machineId: 'origin', installationId: 'origin-installation', nativeServer: 'happier_private' } };
    const domain = DeploymentDomainHeaderV1Schema.parse({
        v: 1, id: input.domainId, environmentId: input.environmentId, targetLinkId: 'link', state: 'active',
        revision: 1, ...content, createdAtMs: 1, updatedAtMs: 1, createdByAccountId: 'owner', placements: [origin, capture],
    });
    const failed = { kind: 'observed' as const, observedAt: 1797421210213, lastAttemptAt: 1797421208974,
        failureCode: 'certificate_renewal_failed' as const,
        currentLeaf: { fingerprint256: 'AA:BB', notBefore: 1797420000000, notAfter: 1797424808000 } };
    const dispatch = vi.fn<Parameters<typeof createOwnServerDomainActions>[0]['dispatch']>()
        .mockResolvedValueOnce(failed).mockRejectedValueOnce(new RpcError('edge unavailable', RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE))
        .mockResolvedValueOnce({ ok: false, errorCode: 'deployment_access_denied', error: 'deployment_access_denied' });
    const actions = createOwnServerDomainActions({ serverId: input.serverId, machineId: 'controller',
        serverHttpBaseUrl: 'https://home.test', credentials: { token: 'fixture', encryption: null },
        storage: async () => ({ ok: true, environmentId: input.environmentId, revision: 1, domain }),
        open: unexpected, readEnvironment: unexpected, readReceipt: unexpected, readInstallation: unexpected,
        createContent: unexpected, persistPreparedContent: unexpected, headers: unexpected, dispatch,
    });
    expect(await actions('deployments.domains.verify', input, {})).toMatchObject({ ok: true, certificateRenewal: failed });
    expect(await actions('deployments.domains.verify', input, {})).toMatchObject({ ok: true, certificateRenewal: { kind: 'unknown' } });
    expect(await actions('deployments.domains.verify', input, {})).toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
    expect(dispatch.mock.calls).toHaveLength(3);
    expect(dispatch.mock.calls.map(([job]) => job)).toEqual(Array.from({ length: 3 }, () =>
        expect.objectContaining({ machineId: 'edge', installationId: 'edge-installation', capture, projection: 'certificateRenewal' })));
});

describe('Environment Domain retirement', () => {
    it.each([false, true])('reviews another target Link Domain only for whole Environment removal: %s', async removeEnvironment => {
        const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'runtime-domain', environmentId: 'environment',
            targetLinkId: 'runtime-link', revision: 1, state: 'active', contentArtifactId: 'runtime-domain-content',
            contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1, provider: true });
        const result = await prepareOwnServerTeardownDomainReviewedChildren({ actionId: 'deployments.teardown', context: {},
            input: { serverId: 'home', environmentId: 'environment', targetLinkId: 'data-link', ...(removeEnvironment ? { removeEnvironment: true } : {}),
                expectedRevision: 1, expectedTargetLinkRevision: 1, requestKey: 'delete-project', reason: 'manual',
                contentArtifactId: 'receipt', contentHeaderVersion: 1, contentBodyVersion: 1 } }, {
            serverId: 'home', readEnvironment: unexpected, open: unexpected,
            dispatch: unexpected, readReceipt: unexpected, readInstallation: unexpected,
            // Home storage is the boundary; the real review owner must select the same scope as retirement.
            storage: async actionId => actionId === 'deployments.domains.list'
                ? { ok: true, environmentId: 'environment', revision: 1, domains: [domain], nextCursor: null }
                : unexpected(),
        });
        if (removeEnvironment) expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        else expect(result).toBeNull();
    });

    it.each([false, true])('automatically retires an earlier saved Domain on another target Link only for whole Environment removal: %s', async removeEnvironment => {
        const artifactId = 'runtime-domain-content';
        const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'runtime-domain', environmentId: 'environment',
            targetLinkId: 'runtime-link', revision: 1, state: 'active', contentArtifactId: artifactId,
            contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1, provider: true });
        const retired: string[] = [];
        const actions = createOwnServerDomainActions({ serverId: 'home', machineId: 'machine',
            credentials: { token: 'fixture', encryption: null }, serverHttpBaseUrl: 'https://home.test',
            // Home storage returns all Environment Domains; retirement owns target selection.
            storage: async actionId => actionId === 'deployments.domains.list'
                ? { ok: true, environmentId: 'environment', revision: 1, domains: [domain], nextCursor: null }
                : unexpected(),
            open: async () => ({ artifactId, encryptionMode: 'e2ee' as const, access: 'owner' as const, revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: 'deployment-domain.v1', title: 'app.example.test' },
                body: JSON.stringify({ hostname: 'app.example.test', target: { kind: 'provider' } }) }),
            retireProviderDomain: async ({ domain: selected }) => { retired.push(selected.id);
                return { ok: true, environmentId: 'environment', revision: 1, domain: { ...selected, deletedAtMs: 2 } }; },
            dispatch: unexpected, readEnvironment: unexpected,
            readReceipt: unexpected, readInstallation: unexpected, createContent: unexpected,
            persistPreparedContent: unexpected, headers: unexpected });
        expect(await actions.retireEnvironment({ environmentId: 'environment', targetLinkId: 'data-link', ...(removeEnvironment ? { removeEnvironment: true } : {}),
            expectedRevision: 1, requestKey: 'delete-project' }, { authority: 'account_automation' })).toBeNull();
        expect(retired).toEqual(removeEnvironment ? [domain.id] : []);
    });

    it('settles a provider removal that only created an approval request as a coded partial failure', async () => {
        const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'domain', environmentId: 'environment',
            targetLinkId: 'link', revision: 1, state: 'active', contentArtifactId: 'domain-content',
            contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1, provider: true });
        const actions = createOwnServerDomainActions({ serverId: 'home', machineId: 'machine',
            credentials: { token: 'fixture', encryption: null }, serverHttpBaseUrl: 'https://home.test',
            // Home storage is the transport boundary: one page holding the provider Domain.
            storage: async actionId => actionId === 'deployments.domains.list'
                ? { ok: true, environmentId: 'environment', revision: 1, domains: [domain], nextCursor: null }
                : unexpected(),
            open: async () => ({ artifactId: 'domain-content', revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: 'deployment-domain.v1', title: 'app.example.test' },
                body: JSON.stringify({ hostname: 'app.example.test', target: { kind: 'provider' } }) }),
            // The provider owner parked its removal behind a person's review instead of settling it.
            retireProviderDomain: async () => ({ kind: 'approval_request_created', artifactId: 'approval', actionId: 'deployments.domains.remove' }),
            dispatch: unexpected, readEnvironment: unexpected, readReceipt: unexpected, readInstallation: unexpected,
            createContent: unexpected, persistPreparedContent: unexpected, headers: unexpected });
        const result = await actions.retireEnvironment({ environmentId: 'environment', expectedRevision: 1, requestKey: 'teardown' }, {});
        expect(result).toMatchObject({ ok: false, errorCode: 'invalid_action_output',
            details: { domainId: 'domain', step: 'removeDomain', partial: true } });
    });
});


it.each([DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, 'deployments.domains.verify'] as const)(
    'settles both collector captures before returning the typed private refusal from %s', async actionId => {
    const base = createDeploymentEnvironmentDetailV1();
    const environment = { ...base, environment: { ...base.environment, telemetryMachineId: 'collector-app' } };
    const link = environment.targetLinks[0]!.targetLink;
    const machine = { machineId: 'machine', installationId: 'installed', dockerEngineId: 'engine' };
    const content = { contentArtifactId: 'collector-domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const serverId = environment.environment.serverId;
    const verify = actionId === 'deployments.domains.verify';
    const input = verify
        ? { serverId, environmentId: environment.environment.id, domainId: 'collector-domain', expectedDomainRevision: 1,
            expectedRevision: environment.environment.revision, requestKey: 'verify-collector' }
        : { serverId, environmentId: environment.environment.id, targetLinkId: link.id, domainId: 'collector-domain',
            expectedRevision: environment.environment.revision, expectedTargetLinkRevision: link.revision, requestKey: 'reviewed-add', ...content };
    const requiredFact = 'reachabilityPosture';
    const target = { kind: 'machine' as const, machineId: machine.machineId };
    const envelope = { v: 1 as const, requestId: 'request', target, input };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture', binding: {
        serverIdentityId: serverId, accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 1 },
        machineId: machine.machineId, installationId: machine.installationId, environmentId: input.environmentId,
        actionId, deploymentChildRoot: true, requestId: envelope.requestId, accountEncryptionMode: 'plain', target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope as never),
        deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, input) } });
    const placements = (['privateOrigin', 'public'] as const).map(listener => ({ desired: true, listener, content, dockerEngineId: 'engine',
        placement: { serverId, accountId: 'owner', environmentId: input.environmentId, targetLinkId: link.id, domainId: input.domainId,
            machineId: machine.machineId, installationId: machine.installationId, requestId: envelope.requestId,
            actionOperationId: 'domain-op', nativeServer: listener } }));
    const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: input.domainId, environmentId: input.environmentId,
        targetLinkId: link.id, state: verify ? 'active' : 'pending', revision: 1, ...content, createdAtMs: 1, updatedAtMs: 1, createdByAccountId: 'owner', placements });
    const calls: unknown[] = [];
    // Network boundaries stand in for the installed child and Home. The native suite
    // verifies the actual observer/signing path and Home verifies proofs on write.
    const transition = vi.spyOn(axios, 'request').mockImplementation(async config => {
        calls.push(DeploymentDomainTransitionInputV1Schema.parse(config?.data).observations.map(({ capture, state, networkExposure }) =>
            ({ listener: capture.listener, state, kind: networkExposure?.kind })));
        return { status: 200, data: { ok: true, environmentId: input.environmentId, revision: 1,
            domain: { ...domain, state: 'warning', revision: 2 } } };
    });
    try {
        const actions = createOwnServerDomainActions({ serverId, machineId: machine.machineId, serverHttpBaseUrl: 'https://home.test',
            credentials: { token: 'fixture', encryption: null }, readEnvironment: async () => environment,
            readTelemetryCollectorPlacement: async () => ({ kind: 'ready', ...machine, deploymentId: 'collector-release' }),
            storage: async () => ({ ok: true, environmentId: input.environmentId, revision: 1, domain }),
            open: async () => ({ artifactId: content.contentArtifactId, header: { kind: 'deployment-domain.v1', title: 'Collector' },
                revision: { headerVersion: 1, bodyVersion: 1 }, body: JSON.stringify({ hostname: 'collector.example.test', target: { kind: 'telemetry' } }) }),
            readReceipt: unexpected, readInstallation: unexpected, createContent: unexpected, persistPreparedContent: unexpected,
            headers: async () => ({}),
            async dispatch(job) {
                if (job.kind === 'domainDiscover') return { ...machine, privateNetworks: [], replicas: [],
                    caddy: { status: 'ready', containerId: 'caddy', containerName: 'caddy', adminSocketPath: '/run/caddy.sock', networkNames: [],
                        servers: [{ serverId: 'privateOrigin', listen: [':8080'], tls: false, automaticHttpsDisabled: true, endpoints: [] },
                            { serverId: 'public', listen: [':443'], tls: true, automaticHttpsDisabled: false,
                                endpoints: [{ hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443 }] }] } };
                if (job.kind !== 'domain') return unexpected();
                const proof = { version: 1, algorithm: 'ed25519', signature: Buffer.alloc(64).toString('base64url') };
                return job.capture.listener === 'privateOrigin' ? { capture: job.capture, proof, state: 'warning',
                    networkExposure: { kind: 'unavailable', reason: 'private_scope_unenforceable', requiredFact } }
                    : { capture: job.capture, proof, state: 'active',
                        networkExposure: { kind: 'ready', listener: 'public', localOrigin: true, fallback: false, listeners: [] } };
            },
        });
        const result = await actions(actionId, input, { externalActionExecutionAuthorization: authorization,
            originalActionEnvelope: envelope as never, operationAcceptance: { operationId: 'domain-op', accept() {} } });
        expect(calls).toEqual([[{ listener: 'privateOrigin', state: 'warning', kind: 'unavailable' },
            { listener: 'public', state: 'active', kind: 'ready' }]]);
        expect(result).toMatchObject({ ok: false, errorCode: 'private_scope_unenforceable', details: { requiredFact } });
        expect(readDeploymentFailureRecoveryV1('private_scope_unenforceable', 'details' in result ? result.details : undefined)).toMatchObject({
            remedy: expect.stringContaining('native interface'), nextAction: { destination: 'domains' },
        });
    } finally { transition.mockRestore(); }
});

it('publishes only the maintenance toggle and returns a refused Domain body as a typed outcome', async () => {
    const detail = createDeploymentEnvironmentDetailV1();
    const { id: environmentId, serverId, controllerMachineId: machineId, revision, createdByAccountId: accountId } = detail.environment;
    const link = detail.targetLinks[0]!.targetLink;
    const [member] = link.members;
    if (!member) throw new Error('Expected an installed member');
    const content = DeploymentDomainContentV1Schema.parse({
        hostname: 'app.example.test', target: { service: 'web', containerPort: 8080 },
        healthCheck: { path: '/ready', expectStatus: 204 },
        maintenancePage: true,
    });
    const domains = ['readable', 'refused'].map(id => DeploymentDomainHeaderV1Schema.parse({
        v: 1, id, environmentId, targetLinkId: link.id, revision: 3, state: 'active',
        contentArtifactId: `retained-${id}`, contentHeaderVersion: 2, contentBodyVersion: 4,
        createdByAccountId: accountId, createdAtMs: 1, updatedAtMs: 1,
    }));
    const [readable, refused] = domains;
    if (!readable || !refused) throw new Error('Expected two retained Domains');
    const published: unknown[] = [];
    const publisher = { contentArtifactId: 'replacement-body', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const target = { kind: 'machine' as const, machineId };
    const endpoint = 'https://home.test';
    const denial = readSignedHomeAuthorizationHttpError(403, {
        error: 'credential_scope_denied', authorizationRefusal: 'deployment_domain_preparation',
    }, `${endpoint}/v1/artifacts/${refused.contentArtifactId}`);
    if (!denial) throw new Error('Expected a typed signed Home refusal');
    const storage: NonNullable<ActionExecutorDeps['deploymentAction']> = async (actionId, input) => {
        if (actionId === 'deployments.environments.get') return { ok: true, environment: detail.environment, targetLinks: [link] };
        if (actionId === 'deployments.domains.list') return { ok: true, environmentId, revision, domains, nextCursor: null };
        if (actionId !== DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1) return unexpected();
        expect(input).toMatchObject({ domainId: readable.id, expectedDomainRevision: readable.revision,
            expectedRevision: revision, ...publisher });
        return { ok: true, environmentId, revision: revision + 1, domain: { ...readable, ...publisher } };
    };
    const controller = createOwnServerDomainActions({
        serverId, machineId, serverHttpBaseUrl: endpoint, credentials: { token: 'fixture', encryption: null }, storage,
        readEnvironment: async () => detail, readInstallation: unexpected, readReceipt: unexpected,
        persistPreparedContent: unexpected, headers: unexpected,
        open: async artifactId => {
            if (artifactId === refused.contentArtifactId) throw denial;
            expect(artifactId).toBe(readable.contentArtifactId);
            return { artifactId, header: { kind: 'deployment-domain.v1', title: content.hostname },
                body: JSON.stringify(content), revision: { headerVersion: readable.contentHeaderVersion, bodyVersion: readable.contentBodyVersion } };
        },
        createContent: async replacement => { published.push(replacement); return publisher; },
        async dispatch(job) {
            if (job.kind !== 'domainDiscover') return unexpected();
            return { machineId: member.machineId, installationId: member.installationId, dockerEngineId: 'engine',
                privateNetworks: [], replicas: [], caddy: { status: 'ready', containerId: 'caddy', containerName: 'caddy',
                    adminSocketPath: '/run/caddy.sock', networkNames: [], servers: [
                        { serverId: 'privateOrigin', listen: [':8080'], tls: false, automaticHttpsDisabled: true, endpoints: [] },
                        { serverId: 'public', listen: [':443'], tls: true, automaticHttpsDisabled: false,
                            endpoints: [{ hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443 }] },
                    ] } };
        },
    });
    const executor = createActionExecutor({
        deploymentAction: storage, resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(storage),
    });
    const result = await executor.execute('deployments.environments.maintenance.set',
        { serverId, environmentId, enabled: false }, {
            serverId, runtimeAccountId: accountId, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            actionRequestId: 'turn-off-maintenance', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
            async executeOrdinaryChildAction(actionId, raw, options) {
                expect(actionId).toBe(DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1);
                const input = DeploymentActionInputSchemasV1[DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1].parse(raw);
                const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: options?.actionRequestId, target, input });
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture', binding: {
                    serverIdentityId: serverId, accountId, custodianAccountId: accountId,
                    authentication: { kind: 'account', tokenEpoch: 1 }, machineId, installationId: member.installationId,
                    environmentId, actionId, deploymentChildRoot: true, requestId: envelope.requestId,
                    accountEncryptionMode: 'plain', target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope as never),
                    deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, input),
                } });
                const output = await controller(DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, input, {
                    externalActionExecutionAuthorization: authorization, originalActionEnvelope: envelope,
                });
                return 'errorCode' in output ? ActionExecuteFailureSchema.parse(output) : { ok: true, result: output };
            },
        });
    expect(published).toEqual([{ ...content, maintenancePage: false }]);
    expect(result).toMatchObject({ ok: true, result: { revision: revision + 1, outcomes: [
        { domainId: readable.id, ok: true, state: 'active' },
        { domainId: refused.id, ok: false, errorCode: 'credential_scope_denied', failureCause: denial.failure.failureCause },
    ] } });
});

describe('ownServer domain fan-out cost contracts', () => {
    function createCloudflareEnvironmentAndDomains(count: number) {
        const detail = createDeploymentEnvironmentDetailV1();
        const link = detail.targetLinks[0]!.targetLink;
        link.members = [
            { machineId: detail.environment.controllerMachineId, installationId: 'inst-1', state: 'active' },
            { machineId: 'machine-joining', installationId: 'inst-2', state: 'joining' },
        ];
        link.machines = link.members.map(m => m.machineId);
        const environment = {
            ...detail,
            content: {
                ...detail.content,
                cloudflareTunnels: [{ tunnelId: 'tunnel-1', name: 'env-tunnel', accountId: 'cf-account-1' }],
            },
        };
        const domains = Array.from({ length: count }, (_, idx) => DeploymentDomainHeaderV1Schema.parse({
            v: 1, id: `domain-${idx + 1}`, environmentId: detail.environment.id,
            targetLinkId: link.id, revision: 1, state: 'active',
            contentArtifactId: `artifact-${idx + 1}`, contentHeaderVersion: 1, contentBodyVersion: 1,
            createdByAccountId: detail.environment.createdByAccountId, createdAtMs: 1, updatedAtMs: 1,
        }));
        const contents = new Map(domains.map((d, idx) => {
            const hostname = `app-${idx + 1}.example.test`;
            return [d.contentArtifactId, DeploymentDomainContentV1Schema.parse({
                hostname,
                target: { service: 'web', containerPort: 3000 },
                ingress: {
                    provider: { kind: 'builtin', id: 'cloudflareNamed' },
                    config: {
                        hostname,
                        controller: {
                            accountId: 'cf-account-1',
                            zoneId: 'cf-zone-1',
                            tunnel: { kind: 'create', name: 'env-tunnel' },
                            owned: [],
                            dnsOwnership: [],
                            connector: { imageRef: 'connector:1', version: '1' },
                        },
                    },
                    credentialRefs: [{
                        purpose: 'tunnel.manage',
                        credentialRef: {
                            kind: 'connectedAccount',
                            account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'cf-acc' },
                        },
                    }],
                },
                cloudflarePreparation: {
                    tunnelId: 'tunnel-1',
                    owned: [{ hostname, expectedService: 'http://127.0.0.1:8080' }],
                    dnsOwnership: [],
                },
            })];
        }));
        return { environment, link, domains, contents };
    }

    it('reads environment once and prepares membership domain children concurrently in deterministic order', async () => {
        const { environment, link, domains, contents } = createCloudflareEnvironmentAndDomains(3);
        let readEnvCalls = 0;
        let inFlight = 0;
        let maxInFlight = 0;
        const result = await prepareOwnServerMembershipDomainReviewedChildren({
            environmentId: environment.environment.id, targetLinkId: link.id, requestKey: 'membership-req',
        }, {}, {
            serverId: environment.environment.serverId,
            readEnvironment: async () => { readEnvCalls += 1; return environment; },
            storage: async actionId => actionId === 'deployments.domains.list'
                ? { ok: true, environmentId: environment.environment.id, revision: 1, domains, nextCursor: null }
                : unexpected(),
            open: async id => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise<void>(resolve => setTimeout(resolve, 25));
                inFlight -= 1;
                return {
                    artifactId: id, header: { kind: 'deployment-domain.v1', title: id },
                    revision: { headerVersion: 1, bodyVersion: 1 }, body: JSON.stringify(contents.get(id)),
                };
            },
            dispatch: unexpected, readReceipt: unexpected, readInstallation: unexpected,
        });
        expect(readEnvCalls).toBe(1);
        expect(maxInFlight).toBeGreaterThanOrEqual(2);
        expect(result && 'children' in result ? result.children.map(c => (c.scopeInput as { owned: Array<{ hostname: string }> }).owned[0]?.hostname) : [])
            .toEqual(['app-1.example.test', 'app-2.example.test', 'app-3.example.test']);
    });

    it('reads environment once, skips per-domain get, and prepares teardown domain children concurrently in order', async () => {
        const { environment, link, domains, contents } = createCloudflareEnvironmentAndDomains(3);
        let readEnvCalls = 0;
        let getDomainCalls = 0;
        let inFlight = 0;
        let maxInFlight = 0;
        const result = await prepareOwnServerTeardownDomainReviewedChildren({
            actionId: 'deployments.teardown', context: {},
            input: {
                serverId: environment.environment.serverId, environmentId: environment.environment.id,
                targetLinkId: link.id, expectedRevision: 1, expectedTargetLinkRevision: 1,
                requestKey: 'teardown-req', reason: 'manual',
                contentArtifactId: 'receipt', contentHeaderVersion: 1, contentBodyVersion: 1,
            },
        }, {
            serverId: environment.environment.serverId,
            readEnvironment: async () => { readEnvCalls += 1; return environment; },
            storage: async actionId => {
                if (actionId === 'deployments.domains.list')
                    return { ok: true, environmentId: environment.environment.id, revision: 1, domains, nextCursor: null };
                if (actionId === 'deployments.domains.get') { getDomainCalls += 1; }
                return unexpected();
            },
            open: async id => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise<void>(resolve => setTimeout(resolve, 25));
                inFlight -= 1;
                return {
                    artifactId: id, header: { kind: 'deployment-domain.v1', title: id },
                    revision: { headerVersion: 1, bodyVersion: 1 }, body: JSON.stringify(contents.get(id)),
                };
            },
            dispatch: unexpected, readReceipt: unexpected, readInstallation: unexpected,
        });
        expect(readEnvCalls).toBe(1);
        expect(getDomainCalls).toBe(0);
        expect(maxInFlight).toBeGreaterThanOrEqual(2);
        expect(result && 'children' in result ? result.children.map(c => (c.scopeInput as { owned: Array<{ hostname: string }> }).owned[0]?.hostname) : [])
            .toEqual(['app-1.example.test', 'app-2.example.test', 'app-3.example.test']);
    });

    // An app's own Domain is removed from its saved placement; only a Cloudflare tunnel needs the Environment, read once.
    it.each([{ route: 'cloudflare', reads: 1 }, { route: 'own', reads: 0 }] as const)('retires every $route Domain of an Environment', async ({ route, reads }) => {
        const { environment, link, domains, contents } = createCloudflareEnvironmentAndDomains(2);
        if (route === 'own') for (const [id, { cloudflarePreparation: _preparation, ingress: _ingress, ...content }] of contents) contents.set(id, content);
        const serverId = environment.environment.serverId;
        const machineId = environment.environment.controllerMachineId;
        let readEnvCalls = 0;
        const domainsWithPlacement = domains.map(d => ({
            ...d,
            placements: [{
                desired: false, listener: 'privateOrigin' as const, dockerEngineId: 'engine',
                content: { contentArtifactId: d.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
                placement: {
                    serverId, accountId: environment.environment.createdByAccountId,
                    environmentId: environment.environment.id, targetLinkId: link.id, domainId: d.id,
                    machineId, installationId: 'inst-1', requestId: 'req-1',
                    actionOperationId: 'op-1', nativeServer: 'privateOrigin',
                },
            }],
        }));
        const transition = vi.spyOn(axios, 'request').mockImplementation(async () => ({
            status: 200,
            data: { ok: true, environmentId: environment.environment.id, revision: 2, domain: { ...domainsWithPlacement[0]!, state: 'active', deletedAtMs: 2 } },
        }));
        try {
            const actions = createOwnServerDomainActions({
                serverId, machineId, serverHttpBaseUrl: 'https://home.test',
                credentials: { token: 'fixture', encryption: null },
                readEnvironment: async () => { readEnvCalls += 1; return environment; },
                storage: async actionId => actionId === 'deployments.domains.list'
                    ? { ok: true, environmentId: environment.environment.id, revision: 1, domains: domainsWithPlacement, nextCursor: null }
                    : unexpected(),
                open: async id => ({
                    artifactId: id, header: { kind: 'deployment-domain.v1', title: id },
                    revision: { headerVersion: 1, bodyVersion: 1 }, body: JSON.stringify(contents.get(id)),
                }),
                readReceipt: unexpected, readInstallation: unexpected, createContent: unexpected,
                persistPreparedContent: unexpected, headers: async () => ({}),
                async dispatch(job) {
                    if (job.kind !== 'domain') return unexpected();
                    const proof = { version: 1 as const, algorithm: 'ed25519' as const, signature: Buffer.alloc(64).toString('base64url') };
                    return {
                        capture: job.capture, state: 'removed' as const,
                        removal: { kind: 'removed' as const, placement: job.capture.placement, routeIds: ['route-1'], proof },
                        proof,
                    };
                },
            });
            const res = await actions.retireEnvironment({
                environmentId: environment.environment.id, expectedRevision: 1, requestKey: 'retire-cf',
            }, {
                operationAcceptance: { operationId: 'op-1', accept() {} },
                hostReviewedChild: {
                    preparedChildren: domains.map(() => ({
                        action: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare-named/disable' },
                        role: 'disable',
                        input: { tunnelId: 'tunnel-1' },
                    })),
                    invoke: async () => ({ ok: true as const, result: { kind: 'verified' } }),
                },
            });
            expect(res).toBeNull();
            expect(readEnvCalls).toBe(reads);
        } finally { transition.mockRestore(); }
    });

    it('fetches selected target link during teardown review for non-runtime-lineage unprepared domains without false target_mismatch', async () => {
        const { environment, link } = createCloudflareEnvironmentAndDomains(1);
        const nonRuntimeLink = {
            ...link,
            id: 'other-link',
            revision: 2,
            members: [{ machineId: environment.environment.controllerMachineId, installationId: 'inst-1', state: 'active' as const }],
            machines: [environment.environment.controllerMachineId],
        };
        const environmentWithOtherLink = {
            ...environment,
            targetLinks: [...environment.targetLinks, { targetLink: nonRuntimeLink }],
        };
        const unpreparedDomain = DeploymentDomainHeaderV1Schema.parse({
            v: 1, id: 'other-link-domain', environmentId: environment.environment.id,
            targetLinkId: nonRuntimeLink.id, revision: 1, state: 'active',
            contentArtifactId: 'other-artifact', contentHeaderVersion: 1, contentBodyVersion: 1,
            createdByAccountId: environment.environment.createdByAccountId, createdAtMs: 1, updatedAtMs: 1,
        });
        const unpreparedContent = DeploymentDomainContentV1Schema.parse({
            hostname: 'other.example.test',
            target: { service: 'web', containerPort: 3000 },
            ingress: {
                provider: { kind: 'builtin', id: 'cloudflareNamed' },
                config: {
                    hostname: 'other.example.test',
                    controller: {
                        accountId: 'cf-account-1',
                        zoneId: 'cf-zone-1',
                        tunnel: { kind: 'create', name: 'env-tunnel' },
                        owned: [],
                        dnsOwnership: [],
                        connector: { imageRef: 'connector:1', version: '1' },
                    },
                },
                credentialRefs: [{
                    purpose: 'tunnel.manage',
                    credentialRef: {
                        kind: 'connectedAccount',
                        account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'cf-acc' },
                    },
                }],
            },
        });
        const readRequests: Array<{ targetLinkId?: string; targetLinkScope?: string }> = [];
        const result = await prepareOwnServerTeardownDomainReviewedChildren({
            actionId: 'deployments.teardown', context: {},
            input: {
                serverId: environment.environment.serverId, environmentId: environment.environment.id,
                targetLinkId: link.id, removeEnvironment: true,
                expectedRevision: 1, expectedTargetLinkRevision: 1,
                requestKey: 'teardown-non-runtime', reason: 'manual',
                contentArtifactId: 'receipt', contentHeaderVersion: 1, contentBodyVersion: 1,
            },
        }, {
            serverId: environment.environment.serverId,
            readEnvironment: async args => {
                readRequests.push({ targetLinkId: args.targetLinkId, targetLinkScope: args.targetLinkScope });
                // Unscoped read only returns runtime lineage (without other-link); selected read returns other-link.
                return args.targetLinkId === nonRuntimeLink.id ? environmentWithOtherLink : environment;
            },
            storage: async actionId => actionId === 'deployments.domains.list'
                ? { ok: true, environmentId: environment.environment.id, revision: 1, domains: [unpreparedDomain], nextCursor: null }
                : unexpected(),
            open: async id => ({
                artifactId: id, header: { kind: 'deployment-domain.v1', title: id },
                revision: { headerVersion: 1, bodyVersion: 1 }, body: JSON.stringify(unpreparedContent),
            }),
            dispatch: async job => {
                if (job.kind !== 'domainDiscover') return unexpected();
                return {
                    machineId: environment.environment.controllerMachineId,
                    installationId: 'inst-1',
                    dockerEngineId: 'engine',
                    privateNetworks: [],
                    replicas: [{ containerName: 'web-1', networkNames: ['net'] }],
                    caddy: {
                        status: 'ready', containerId: 'caddy', containerName: 'caddy',
                        adminSocketPath: '/run/caddy.sock', networkNames: ['net'],
                        servers: [{ serverId: 'privateOrigin', listen: [':8080'], tls: false, automaticHttpsDisabled: true,
                            endpoints: [{ hostAddress: '127.0.0.1', hostPort: 8080, containerPort: 8080 }] }],
                        containerOrigins: [{ serverId: 'privateOrigin', service: 'http://caddy:8080', networkName: 'net' }],
                    },
                };
            },
            readReceipt: unexpected, readInstallation: unexpected,
        });
        expect(readRequests).toEqual([
            { targetLinkId: undefined, targetLinkScope: undefined },
            { targetLinkId: 'other-link', targetLinkScope: 'selected' },
        ]);
        expect(result).toMatchObject({
            children: [{
                action: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare-named/disable' },
                role: 'disable',
                input: { tunnelName: 'env-tunnel', owned: [{ hostname: 'other.example.test' }] },
            }],
        });
    });

    it('reconciles stale active native telemetry Domains after Collector Move while skipping matching, non-telemetry, and provider Domains', async () => {
        const environment = createDeploymentEnvironmentDetailV1();
        const link = environment.targetLinks[0]!.targetLink;
        const controllerMachineId = environment.environment.controllerMachineId;
        const staleTelemetryDomain = DeploymentDomainHeaderV1Schema.parse({
            v: 1, id: 'domain-telemetry-stale', environmentId: environment.environment.id, targetLinkId: link.id,
            revision: 4, state: 'active', contentArtifactId: 'art-telemetry-stale', contentHeaderVersion: 1, contentBodyVersion: 1,
            createdByAccountId: environment.environment.createdByAccountId, createdAtMs: 1, updatedAtMs: 1,
            placements: [{ placement: { serverId: environment.environment.serverId, accountId: environment.environment.createdByAccountId,
                environmentId: environment.environment.id, targetLinkId: link.id, domainId: 'domain-telemetry-stale',
                machineId: controllerMachineId, installationId: 'inst-1', actionOperationId: 'op-0', requestId: 'req-0',
                nativeServer: 'privateOrigin' }, content: { contentArtifactId: 'art-telemetry-stale', contentHeaderVersion: 1, contentBodyVersion: 1 },
                desired: true, listener: 'privateOrigin', dockerEngineId: 'engine' }],
        });
        const currentTelemetryDomain = DeploymentDomainHeaderV1Schema.parse({
            v: 1, id: 'domain-telemetry-current', environmentId: environment.environment.id, targetLinkId: link.id,
            revision: 3, state: 'active', contentArtifactId: 'art-telemetry-current', contentHeaderVersion: 1, contentBodyVersion: 1,
            createdByAccountId: environment.environment.createdByAccountId, createdAtMs: 1, updatedAtMs: 1,
            placements: [{ placement: { serverId: environment.environment.serverId, accountId: environment.environment.createdByAccountId,
                environmentId: environment.environment.id, targetLinkId: link.id, domainId: 'domain-telemetry-current',
                machineId: controllerMachineId, installationId: 'inst-1', actionOperationId: 'op-0', requestId: 'req-0',
                nativeServer: 'privateOrigin' }, content: { contentArtifactId: 'art-telemetry-current', contentHeaderVersion: 1, contentBodyVersion: 1 },
                desired: true, listener: 'privateOrigin', dockerEngineId: 'engine',
                telemetryCollector: { machineId: 'collector-app-virtual', deploymentId: 'collector-dep-1' } }],
        });
        const appDomain = DeploymentDomainHeaderV1Schema.parse({
            v: 1, id: 'domain-app', environmentId: environment.environment.id, targetLinkId: link.id,
            revision: 2, state: 'active', contentArtifactId: 'art-app', contentHeaderVersion: 1, contentBodyVersion: 1,
            createdByAccountId: environment.environment.createdByAccountId, createdAtMs: 1, updatedAtMs: 1,
        });
        const addedDomains: unknown[] = [];
        const machine = { machineId: controllerMachineId, installationId: 'inst-1', dockerEngineId: 'engine' };
        const transition = vi.spyOn(axios, 'request').mockResolvedValue({
            status: 200,
            data: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision + 1,
                domain: { ...staleTelemetryDomain, revision: 6, state: 'active' } },
        });
        try {
        const actions = createOwnServerDomainActions({
            serverId: environment.environment.serverId,
            machineId: controllerMachineId,
            serverHttpBaseUrl: 'https://home.test',
            credentials: { token: 'fixture', encryption: null },
            headers: async () => ({}),
            readEnvironment: async () => environment,
            readTelemetryCollectorPlacement: async () => ({
                kind: 'ready', machineId: controllerMachineId, installationId: 'inst-1', deploymentId: 'collector-dep-1',
                app: { environmentId: 'collector-env', serviceName: 'collector', port: 4318 },
            }),
            storage: async (actionId, input) => {
                if (actionId === 'deployments.domains.list') {
                    return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                        domains: [staleTelemetryDomain, currentTelemetryDomain, appDomain], nextCursor: null };
                }
                if (actionId === 'deployments.domains.add') {
                    addedDomains.push(input);
                    return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision + 1,
                        domain: { ...staleTelemetryDomain, revision: 5, state: 'pending',
                            placements: [{ placement: { serverId: environment.environment.serverId, accountId: environment.environment.createdByAccountId,
                                environmentId: environment.environment.id, targetLinkId: link.id, domainId: staleTelemetryDomain.id,
                                machineId: controllerMachineId, installationId: 'inst-1', actionOperationId: 'op-1', requestId: 'req-1',
                                nativeServer: 'privateOrigin' }, content: { contentArtifactId: 'art-telemetry-stale', contentHeaderVersion: 1, contentBodyVersion: 1 },
                                desired: true, listener: 'privateOrigin', dockerEngineId: 'engine',
                                telemetryCollector: { machineId: 'collector-app-virtual', deploymentId: 'collector-dep-1' } }] } };
                }
                return unexpected();
            },
            open: async id => ({
                artifactId: id, header: { kind: 'deployment-domain.v1', title: id },
                revision: { headerVersion: 1, bodyVersion: 1 },
                body: JSON.stringify(id.startsWith('art-telemetry')
                    ? { hostname: 'telemetry.example.test', target: { kind: 'telemetry' } }
                    : { hostname: 'app.example.test', target: { service: 'web', containerPort: 8080 } }),
            }),
            dispatch: async job => {
                if (job.kind === 'domainDiscover') {
                    return { ...machine, privateNetworks: [], replicas: [{ containerName: 'collector-1', networkNames: ['net'] }],
                        caddy: { status: 'ready', containerId: 'caddy', containerName: 'caddy', adminSocketPath: '/run/caddy.sock', networkNames: ['net'],
                            servers: [{ serverId: 'privateOrigin', listen: [':8080'], tls: false, automaticHttpsDisabled: true,
                                endpoints: [{ hostAddress: '127.0.0.1', hostPort: 8080, containerPort: 8080 }] },
                                { serverId: 'public', listen: [':443'], tls: true, automaticHttpsDisabled: false,
                                    endpoints: [{ hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443 }] }] } };
                }
                if (job.kind === 'domain') {
                    return { capture: job.capture, proof: { version: 1, algorithm: 'ed25519', signature: Buffer.alloc(64).toString('base64url') },
                        state: 'active', networkExposure: { kind: 'ready', listener: 'privateOrigin', localOrigin: true, fallback: false, listeners: [] } };
                }
                return unexpected();
            },
            readReceipt: unexpected, readInstallation: unexpected, createContent: unexpected, persistPreparedContent: unexpected,
        });
        environment.environment.telemetryMachineId = 'collector-app-virtual';
        environment.environment.runtimeTargetLinkId = link.id;
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'move-reconcile-1',
            target: { kind: 'machine', machineId: controllerMachineId }, input: { environmentId: environment.environment.id } });
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'tok', binding: {
            serverIdentityId: environment.environment.serverId, accountId: environment.environment.createdByAccountId,
            custodianAccountId: environment.environment.createdByAccountId, authentication: { kind: 'account', tokenEpoch: 0 },
            machineId: controllerMachineId, installationId: 'inst-1', actionId: 'deployments.deploy',
            requestId: envelope.requestId, target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } });
        const settled = await actions.reconcileTelemetryDomains({
            environmentId: environment.environment.id,
            targetLinkId: link.id,
            deploymentId: 'dep-rollout-1',
            requestKey: 'move-reconcile-1',
        }, { externalActionExecutionAuthorization: authorization, originalActionEnvelope: envelope,
            operationAcceptance: { operationId: 'op-1', accept() {} } } as any);
        expect(settled).toBeNull();
        expect(addedDomains).toHaveLength(1);
        expect(addedDomains[0]).toMatchObject({
            domainId: 'domain-telemetry-stale',
            membershipDeploymentId: 'dep-rollout-1',
            telemetryMachineId: 'collector-app-virtual',
            placements: expect.arrayContaining([expect.objectContaining({ telemetryCollectorDeploymentId: 'collector-dep-1' })]),
        });
        } finally { transition.mockRestore(); }
    });
});

it('settles a protected direct probe binding when reconciling an already active ordinary Domain', async () => {
    const environment = createDeploymentEnvironmentDetailV1();
    const { id: environmentId, serverId, createdByAccountId: accountId, controllerMachineId: machineId } = environment.environment;
    const link = environment.targetLinks[0]!.targetLink;
    const member = link.members[0]!;
    const reference = { contentArtifactId: 'legacy-domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const body = { hostname: 'app.example.test', target: { service: 'web', containerPort: 8080 } };
    const domainId = 'legacy-app';
    const operationId = 'membership-operation';
    const requestId = 'membership-request';
    const captures = (['privateOrigin', 'public'] as const).map(listener => ({ desired: true, listener, content: reference,
        dockerEngineId: 'engine', placement: { serverId, accountId, environmentId, targetLinkId: link.id, domainId,
            machineId, installationId: member.installationId, nativeServer: listener, actionOperationId: operationId, requestId } }));
    const active = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: domainId, environmentId, targetLinkId: link.id,
        revision: 3, state: 'active', ...reference, placements: captures, createdAtMs: 1, updatedAtMs: 1, createdByAccountId: accountId });
    const pending = { ...active, revision: 4, state: 'pending' as const };
    const network = { provider: { kind: 'builtin', id: 'tailscale' }, state: 'ready', networkIdentity: 'shared-overlay',
        interfaceName: 'overlay0', addresses: ['100.70.0.2'], sourceRanges: ['100.64.0.0/10'], displayName: null,
        dnsName: null, magicDnsEnabled: false };
    const binding = { interfaceName: network.interfaceName, sourceRanges: network.sourceRanges, exposure: {
        requirementId: 'caddy-origin', exposure: 'privateNetwork', providerId: 'tailscale', networkIdentity: network.networkIdentity,
        hostAddress: '100.70.0.2', hostPort: 9481, protocol: 'tcp',
    } };
    const preparedRef = { ...reference, contentBodyVersion: 2 };
    const published = { ...pending, ...preparedRef, revision: 5, placements: captures.map(capture => ({ ...capture, content: preparedRef })) };
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId,
        target: { kind: 'machine', machineId }, input: { environmentId } });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture', binding: {
        serverIdentityId: serverId, accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 0 },
        machineId, installationId: member.installationId, actionId: 'deployments.deploy', requestId,
        target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } });
    const observed: unknown[] = [];
    const transitions = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: {
        ok: true, environmentId, revision: environment.environment.revision + 1, domain: { ...published, state: 'active' },
    } });
    const bodyWrites: unknown[] = [];
    try {
        const actions = createOwnServerDomainActions({ serverId, machineId, serverHttpBaseUrl: 'https://home.test',
            credentials: { token: 'fixture', encryption: null }, headers: async () => ({}), readEnvironment: async () => environment,
            readReceipt: unexpected, readInstallation: unexpected, createContent: unexpected,
            storage: async (actionId, input) => {
                if (actionId === 'deployments.domains.list') return { ok: true, environmentId, revision: environment.environment.revision,
                    domains: [active], nextCursor: null };
                if (actionId !== 'deployments.domains.add') return unexpected();
                expect(input).toMatchObject({ domainId, membershipDeploymentId: 'accepted-membership', expectedDomainRevision: active.revision });
                return { ok: true, environmentId, revision: environment.environment.revision + 1, domain: pending };
            },
            open: async id => ({ artifactId: id, header: { kind: 'deployment-domain.v1', title: 'App' },
                body: JSON.stringify(body), revision: { headerVersion: 1, bodyVersion: 1 } }),
            async persistPreparedContent(next) {
                expect(next.domain).toMatchObject({ revision: pending.revision, state: 'pending' });
                expect(next.capture).toEqual(captures[0]);
                bodyWrites.push(next.content);
                return published;
            },
            async dispatch(job) {
                if (job.kind === 'domainDiscover') return { machineId, installationId: member.installationId,
                    dockerEngineId: 'engine', privateNetworks: [network], settledPrivateBinding: binding,
                    replicas: [{ containerName: 'web', networkNames: ['workload'] }], caddy: {
                        status: 'ready', containerId: 'caddy', containerName: 'caddy', adminSocketPath: '/run/caddy.sock', networkNames: ['workload'],
                        servers: [{ serverId: 'privateOrigin', listen: [':8080'], tls: false, automaticHttpsDisabled: true, endpoints: [] },
                            { serverId: 'public', listen: [':443'], tls: true, automaticHttpsDisabled: false,
                                endpoints: [{ hostAddress: '0.0.0.0', hostPort: 443, containerPort: 443 }] }],
                        privateOrigins: [{ serverId: 'privateOrigin', endpoint: '100.70.0.2:9481', network }],
                    } };
                if (job.kind !== 'domain') return unexpected();
                observed.push(job.capture.content);
                return { capture: job.capture, state: 'active',
                    proof: { version: 1, algorithm: 'ed25519', signature: Buffer.alloc(64).toString('base64url') } };
            },
        });
        const result = await actions.reconcileMembership({ environmentId, targetLinkId: link.id, deploymentId: 'accepted-membership',
            requestKey: 'membership-reconcile' }, { externalActionExecutionAuthorization: authorization, originalActionEnvelope: envelope,
            operationAcceptance: { operationId, accept() {} } } as Parameters<typeof actions.reconcileMembership>[1]);
        expect(result).toBeNull();
        expect(bodyWrites).toEqual([{ ...body, privatePlacementBindings: [{
            machineId, installationId: member.installationId, nativeServer: 'privateOrigin', dockerEngineId: 'engine', binding,
        }] }]);
        expect(observed).toEqual([preparedRef, preparedRef]);
    } finally { transitions.mockRestore(); }
});
