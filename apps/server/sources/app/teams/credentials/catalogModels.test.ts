import { expect, it } from 'vitest';
import { TeamCredentialResourceCatalogEntryV1Schema, TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams';
import {
    TeamCredentialConnectedAccountSourceBindingV1Schema, TeamCredentialConnectedPoolSourceBindingV1Schema,
    TeamCredentialConnectedSourceBindingV1Schema,
} from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { DaemonProviderModelProjectionRequestV1Schema, type DaemonProviderModelProjectionRequestV1 } from '@happier-dev/protocol/rpc/providers';

import type { Fastify } from '@/app/api/types';
import type { TeamCredentialCatalogReadinessProjection } from './brokerReadiness';
import { projectTeamCredentialCatalogApplications, projectTeamCredentialCatalogModels } from './catalogModels';
import { readTeamCredentialLaunchReadinessRefusal } from '@happier-dev/protocol/teams/credentials/readTeamCredentialLaunchReadinessV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { PrivateLabelStoredV1Schema, projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelV1';

const SOURCE_LABEL = projectPrivateLabelForRecipientV1({
    stored: PrivateLabelStoredV1Schema.parse({ content: { t: 'plain', v: 'Source' }, recipients: [] }),
    recipientAccountId: 'recipient',
});

it.each(['share_again_required', 'team_credential_usage_limit'] as const)('projects each pool share independently when a broker returns %s', async reason => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const target = { kind: 'group', service, groupId: 'pool' };
    const source = TeamCredentialConnectedPoolSourceBindingV1Schema.parse({ v: 1, kind: 'connected_pool', target, poolIncarnation: 'incarnation' });
    const application = { agentTargetKey: 'agent:happier.agent.codex/codex',
        implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
        endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' as const };
    const resources = ['share-a', 'share-b'].map(id => TeamCredentialResourceCatalogEntryV1Schema.parse({
        id, teamId: 'team', displayName: SOURCE_LABEL, resourceRevision: 4, readiness: { kind: 'available' },
        recoveryAction: null, mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
        sessionUsePolicy: 'personal_allowed', providerModels: [], sourcePresentation: { kind: 'connected_service', service },
    }));
    const pooledBrokers = reason === 'team_credential_usage_limit';
    const machineIds = ['machine', 'other-machine'];
    const resetsAtUtc = '2027-01-01T10:00:00.000Z';
    const result: TeamCredentialCatalogReadinessProjection = { ok: true, page: { resources, nextCursor: null },
        brokerReadinessRequests: [], unavailableNativeResourceIds: new Set(), projectionRequests: resources.map(resource => ({
            resourceId: resource.id, teamId: resource.teamId, resourceRevision: 4,
            custodianAccountId: 'custodian', brokerMachineId: pooledBrokers ? null : 'machine', brokerPoolId: pooledBrokers ? 'brokers' : null,
            source, allowedModelIds: null, deliveryMode: 'brokered', directMaterialReferences: [],
        })), brokerReadiness: { unavailable: new Map(), presenceByAccount: new Map(),
            poolSnapshots: new Map(pooledBrokers ? [['custodian\u0000brokers', { poolId: 'brokers', revision: 1,
                members: machineIds.map(machineId => ({ machineId, enabled: true, priorityTier: 0 })),
                availableMachineIds: new Set(machineIds), machineEndpointIds: new Map(), presenceState: 'known' as const }]] : []) } };
    const requests: DaemonProviderModelProjectionRequestV1[] = [];
    const app: Pick<Fastify, 'forwardRpcForUser'> = { forwardRpcForUser: async ({ params }) => {
        const request = DaemonProviderModelProjectionRequestV1Schema.parse(params);
        requests.push(request);
        if (request.machineId === 'other-machine') throw new Error('Broker RPC timed out');
        return { ok: true, result: { status: 'error', error: createProviderErrorV1(pooledBrokers ? 'provider_catalog_unavailable' : reason),
            ...(pooledBrokers ? { teamCredentialReadiness: { kind: 'limit_reached', resetsAtUtc } } : {}) } };
    } };
    const catalog = await projectTeamCredentialCatalogModels(app, result, application);
    expect(requests).toEqual(resources.flatMap(resource => (pooledBrokers ? machineIds : ['machine']).map(machineId => expect.objectContaining({
        machineId, connectedAccountTarget: target,
        connectedPoolShare: { teamId: resource.teamId, resourceId: resource.id, poolIncarnation: 'incarnation' },
    }))));
    expect(catalog.resources.map(resource => resource.readiness)).toEqual(resources.map(() => pooledBrokers
        ? { kind: 'limit_reached', resetsAtUtc }
        : { kind: 'source_unavailable', reason }));
});

it.each(['storage_failure', 'application_mismatch', 'saved_provider_purpose'] as const)('preserves the source RPC failure reason (%s)', async failure => {
    const providerPurpose = { consumer: { pluginId: 'example.provider.source', localId: 'source' }, purpose: 'models' };
    const source = TeamCredentialConnectedAccountSourceBindingV1Schema.parse({ v: 1, kind: 'connected_account', credentialIncarnation: 'incarnation',
        target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'source' } },
        ...(failure === 'saved_provider_purpose' ? { providerPurpose } : {}) });
    const application = { agentTargetKey: 'agent:happier.agent.codex/codex',
        implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
        endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' as const };
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'resource', teamId: 'team', displayName: SOURCE_LABEL,
        resourceRevision: 4, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
        sourcePresentation: { kind: 'connected_service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } } });
    const result: TeamCredentialCatalogReadinessProjection = { ok: true, page: { resources: [resource], nextCursor: null },
        brokerReadinessRequests: [], unavailableNativeResourceIds: new Set(), projectionRequests: [{ resourceId: resource.id, teamId: resource.teamId, resourceRevision: 4,
            custodianAccountId: 'custodian', brokerMachineId: 'machine', brokerPoolId: null, source, allowedModelIds: null,
            deliveryMode: 'brokered', directMaterialReferences: [] }],
        brokerReadiness: { unavailable: new Map(), poolSnapshots: new Map(), presenceByAccount: new Map() } };
    let requests = 0;
    let requestedSource: unknown;
    // RPC is the network boundary; the real projector must not turn a rejected
    // observation into an available empty catalog. No database is opened.
    const app: Pick<Fastify, 'forwardRpcForUser'> = { forwardRpcForUser: async request => {
        requests++;
        requestedSource = request.params;
        if (failure !== 'storage_failure') return { ok: true, result: {
            status: 'error', error: createProviderErrorV1('provider_incompatible_with_agent'),
        } };
        throw Object.assign(new Error('Synthetic missing storage column'), { code: 'P2022' });
    } };
    expect(await projectTeamCredentialCatalogModels(app, result, application)).toMatchObject({ resources: [{
        providerModels: [], readiness: { kind: 'broker_unavailable', reason: failure === 'storage_failure' ? 'projection_unavailable' : 'incompatible' },
        recoveryAction: failure === 'storage_failure' ? 'retry' : 'source_owner_action',
    }] });
    expect(requests).toBe(1);
    if (failure === 'saved_provider_purpose') {
        expect(requestedSource).toMatchObject({ connectedAccountSourcePurpose: providerPurpose, application });
    }
});

it.each([
    ['connected_account', 0],
    ['connected_account', 1],
    ['connected_account', 2],
    ['connected_pool', 1],
] as const)('keeps Direct and brokered catalog reads separate for %s with %s material references', async (kind, count) => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const source = TeamCredentialConnectedSourceBindingV1Schema.parse(kind === 'connected_pool'
        ? { v: 1, kind, poolIncarnation: 'incarnation', target: { kind: 'group', service, groupId: 'pool' } }
        : { v: 1, kind, credentialIncarnation: 'incarnation', target: { kind: 'account', account: { service, accountId: 'source' } } });
    const application = { agentTargetKey: 'agent:happier.agent.codex/codex',
        implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
        endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' as const };
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'resource', teamId: 'team', displayName: SOURCE_LABEL,
        resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: true,
        directMaterialState: count ? 'current' : 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
        sourcePresentation: { kind: 'connected_service', service } });
    const base = { resourceId: resource.id, teamId: resource.teamId, resourceRevision: 1,
        custodianAccountId: 'custodian', brokerMachineId: 'machine', brokerPoolId: null, source, allowedModelIds: null };
    const result: TeamCredentialCatalogReadinessProjection = { ok: true, page: { resources: [resource], nextCursor: null },
        brokerReadinessRequests: [], unavailableNativeResourceIds: new Set(), projectionRequests: [
            { ...base, deliveryMode: 'brokered', directMaterialReferences: [] },
            { ...base, deliveryMode: 'direct', directMaterialReferences: Array.from({ length: count }, (_, index) => ({
                sourceMemberKey: `member-${index}`, sourceVersion: `version-${index}`,
            })) },
        ], brokerReadiness: { unavailable: new Map(), poolSnapshots: new Map(),
            presenceByAccount: new Map([['custodian', { state: 'known' as const, machineIds: new Set(['machine']) }]]) } };
    const requests: DaemonProviderModelProjectionRequestV1[] = [];
    // The daemon RPC is the network boundary. Home's route/dedupe owner and
    // strict request/recipient DTO parsers run unchanged beneath it.
    const app: Pick<Fastify, 'forwardRpcForUser'> = { forwardRpcForUser: async request => {
        expect(request.userId).toBe('custodian');
        requests.push(DaemonProviderModelProjectionRequestV1Schema.parse(request.params));
        return { ok: false, error: 'projection_unavailable' };
    } };
    const projected = await projectTeamCredentialCatalogModels(app, result, application);
    expect(projected.resources[0]).toMatchObject({ providerModels: [],
        readiness: count ? { kind: 'available' } : { kind: 'broker_unavailable', reason: 'projection_unavailable' },
    });
    expect(requests).toHaveLength(2);
    const direct = requests.find(request => request.includeDirectMaterialization === true);
    const brokered = requests.find(request => request.includeDirectMaterialization === undefined);
    expect(direct).toMatchObject({ connectedAccountTarget: source.target });
    expect(direct?.connectedPoolShare).toBeUndefined();
    expect(brokered).toBeDefined();
    if (source.kind === 'connected_pool') {
        expect(brokered?.connectedPoolShare).toEqual({ teamId: resource.teamId, resourceId: resource.id, poolIncarnation: source.poolIncarnation });
    }
});

it.each(['offered', 'key_unavailable', 'key_missing', 'catalog_unavailable'] as const)('asks a connection once for every application of one Agent (%s)', async outcome => {
    const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'provider_connection', connectionId: 'pc-1',
        connectionSecurityFingerprint: `connection-security:v1:${'a'.repeat(43)}`, credentialSlotId: 'apiKey' });
    if (source.kind !== 'provider_connection') throw new Error('expected Provider Connection source fixture');
    const applicationOf = (provider: string, protocol: 'openai-chat' | 'openai-responses', agent = 'pi') => ({
        agentTargetKey: `agent:happier.agent.${agent}/${agent}`,
        implementationIdentity: { pluginId: `happier.provider.${provider}`, localId: provider }, endpointTemplateId: protocol, protocol });
    // A start names every application its Agent could use: one per installed Provider and protocol.
    const applications = [...Array.from({ length: 12 }, (_, index) => `other-${index}`), 'gateway'].flatMap(provider => [
        applicationOf(provider, 'openai-chat'), applicationOf(provider, 'openai-responses')]);
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'resource', teamId: 'team', displayName: SOURCE_LABEL,
        resourceRevision: 4, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
        sourcePresentation: { kind: 'provider', provider: { identity: applications.at(-1)!.implementationIdentity, definitionRevision: 1 } } });
    const result: TeamCredentialCatalogReadinessProjection = { ok: true, page: { resources: [resource], nextCursor: null },
        brokerReadinessRequests: [], unavailableNativeResourceIds: new Set(), projectionRequests: [{ resourceId: resource.id, teamId: resource.teamId, resourceRevision: 4,
            custodianAccountId: 'custodian', brokerMachineId: 'machine', brokerPoolId: null, source, allowedModelIds: null,
            deliveryMode: 'brokered', directMaterialReferences: [] }],
        brokerReadiness: { unavailable: new Map(), poolSnapshots: new Map(), presenceByAccount: new Map() } };
    const requests: DaemonProviderModelProjectionRequestV1[] = [];
    // The daemon RPC is the network boundary; without an application it answers with all of its own.
    const app: Pick<Fastify, 'forwardRpcForUser'> = { forwardRpcForUser: async request => {
        const { agentTargetKey, application } = DaemonProviderModelProjectionRequestV1Schema.parse(request.params);
        requests.push(DaemonProviderModelProjectionRequestV1Schema.parse(request.params));
        if (outcome === 'catalog_unavailable') return { ok: true, result: { status: 'error', error: createProviderErrorV1('provider_catalog_unavailable') } };
        if (outcome !== 'offered') return { ok: true, result: { status: 'error', error: createProviderErrorV1(`provider_secret_${outcome === 'key_missing' ? 'missing' : 'unavailable'}`) } };
        const own = (['openai-chat', 'openai-responses'] as const).map(protocol => ({ ...applicationOf('gateway', protocol), agentTargetKey }));
        return { ok: true, result: { status: 'success', agentTargetKey, currentSelectionRecovery: null,
            groups: own.filter(candidate => !application || JSON.stringify(candidate) === JSON.stringify(application)).map(candidate => ({
                connectionId: source.connectionId, providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named',
                connectionDisplayNameMode: 'custom', connectionRevision: 1, sourceAuthority: { connectionSecurityFingerprint: source.connectionSecurityFingerprint },
                sourceRevision: `source-${candidate.protocol}`, modelLoadAction: 'available', modelLoadPreflightPolicy: null,
                authorization: { authorized: true }, manualModelPolicy: 'allowed', supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
                rows: [{ ref: { agentTargetKey, providerConnectionId: source.connectionId, modelId: 'model-a' },
                    descriptor: { id: 'model-a', name: 'Model A' }, application: candidate, sources: { manual: false, static: true, probe: false },
                    confidence: 'verified_static', compatibility: { result: { status: 'verified', selectedProtocol: candidate.protocol,
                        evidence: { sourceUrls: ['https://docs.example.test'], verifiedAt: '2026-09-10' } },
                        compatibilityFingerprint: 'compatibility:v1:current', confirmed: false },
                    endpointHealth: 'not_checked', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible' }],
            })) } };
    } };

    const pages = await projectTeamCredentialCatalogApplications(app, result, applications);
    expect(requests).toHaveLength(1);
    expect(pages.flatMap(page => page.resources[0]!.providerModels.map(model => model.application))).toEqual(
        outcome === 'offered' ? [applicationOf('gateway', 'openai-chat'), applicationOf('gateway', 'openai-responses')] : []);
    // A key the computer can't open is neither "this Agent can't use it" nor "this computer can't be reached".
    if (outcome !== 'offered') {
        for (const page of pages) {
            expect(page.resources[0]).toMatchObject({ readiness: { kind: 'broker_unavailable', reason: 'projection_unavailable' },
                recoveryAction: outcome === 'key_missing' ? 'source_owner_action' : 'retry' });
            expect(readTeamCredentialLaunchReadinessRefusal(page.resources[0]!, 'brokered'))
                .toBe(outcome === 'catalog_unavailable' ? 'provider_catalog_unavailable'
                    : outcome === 'key_missing' ? 'provider_secret_missing' : 'provider_secret_unavailable');
        }
        return;
    }

    // Another Agent is another question; a single application stays an exact one.
    requests.length = 0;
    const other = applicationOf('gateway', 'openai-chat', 'opencode');
    const mixed = await projectTeamCredentialCatalogApplications(app, result, [...applications, other]);
    expect(requests.map(request => [request.agentTargetKey, request.application])).toEqual([
        [applications[0]!.agentTargetKey, undefined], [other.agentTargetKey, other]]);
    expect(mixed.at(-1)!.resources[0]!.providerModels.map(model => model.application)).toEqual([other]);
});

it.each(['incompatible', 'offline'] as const)('says a delivered key does not fit this Agent, and keeps it while its computer is away (%s)', async outcome => {
    const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'provider_connection', connectionId: 'pc-1',
        connectionSecurityFingerprint: `connection-security:v1:${'a'.repeat(43)}`, credentialSlotId: 'apiKey' });
    if (source.kind !== 'provider_connection') throw new Error('expected Provider Connection source fixture');
    const application = { agentTargetKey: 'agent:happier.agent.opencode/opencode',
        implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' }, endpointTemplateId: 'openai-chat', protocol: 'openai-chat' as const };
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'resource', teamId: 'team', displayName: SOURCE_LABEL,
        resourceRevision: 4, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: false, mayReceiveDirect: true,
        directMaterialState: 'current', sessionUsePolicy: 'personal_allowed', providerModels: [], sourcePresentation: { kind: 'provider', provider: null } });
    const result: TeamCredentialCatalogReadinessProjection = { ok: true, page: { resources: [resource], nextCursor: null },
        brokerReadinessRequests: [], unavailableNativeResourceIds: new Set(), projectionRequests: [{ resourceId: resource.id, teamId: resource.teamId, resourceRevision: 4,
            custodianAccountId: 'custodian', brokerMachineId: null, brokerPoolId: null, source, allowedModelIds: null,
            deliveryMode: 'direct', directMaterialReferences: [] }],
        brokerReadiness: { unavailable: new Map(), poolSnapshots: new Map(),
            presenceByAccount: new Map([['custodian', { state: 'known' as const, machineIds: new Set(['machine']) }]]) } };
    // The daemon RPC is the network boundary.
    const app: Pick<Fastify, 'forwardRpcForUser'> = { forwardRpcForUser: async () => outcome === 'offline' ? { ok: false, error: 'offline' }
        : { ok: true, result: { status: 'error', error: createProviderErrorV1('provider_incompatible_with_agent') } } };
    const { resources } = await projectTeamCredentialCatalogModels(app, result, application);
    expect(readTeamCredentialLaunchReadinessRefusal(resources[0]!, 'direct')).toBe(outcome === 'offline' ? null : 'provider_incompatible_with_agent');
});
