import type { ProviderBrokerExternalRequestPolicySnapshot } from './providerBrokerRequestHandler';
import { plainShareAdmission } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import type { ProviderBrokerRequestPolicyProjectionV1 } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { once } from 'node:events';
import { createServer } from 'node:http';

import { readProviderBrokerResponseBody } from '@/providers/broker/providerBroker.testkit';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { ManagedProviderEndpointHttpAccess } from '@/plugins/runtime/invocation/services/managedServicesAdapter';
import {
    createProviderBrokerRouteGrantSigningInputV1,
    ProviderConnectionIdSchema,
    type PeerTcpTunnelRelayAuthorizationV2,
    type ProviderBrokerResourceTestRelayBindingV1,
    type ProviderBrokerModelRouteGrantPayloadV1,
    type SignedProviderBrokerModelRouteGrantV1,
} from '@happier-dev/protocol';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { createProviderBrokerRequestHandler } from './providerBrokerRequestHandler';
import { createProviderConnectionHttpTransport } from './providerConnectionHttpTransport';
import { writeProviderBrokerApplicationFailure } from './providerBrokerApplicationServer';
import { readProviderBrokerEndpointUrl } from './providerBrokerPrivateProtocol';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';

const key = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(11)), secretKey: new Uint8Array(32).fill(11) };
const payload: ProviderBrokerModelRouteGrantPayloadV1 = {
    v: 1, grantId: 'grant', aud: 'happier-provider-broker-route-v1', issuedAt: 100, expiresAt: 200,
    teamId: 'team', resourceId: 'resource',
    sourceRevision: 'source-revision-7',
    brokerPlacementFingerprint: 'c'.repeat(64),
    initiatorTokenEpoch: 0,
    initiator: { accountId: 'requester', machineId: 'worker', endpointId: 'a'.repeat(64) },
    target: { custodianAccountId: 'custodian', machineId: 'broker', endpointId: 'b'.repeat(64) },
    consumer: { kind: 'session', sessionId: 'session' },
    application: {
        agentTargetKey: 'codex',
        implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
        endpointTemplateId: 'cliproxyapi-openai-responses',
        protocol: 'openai-chat',
    },
};
const providerSource = TeamCredentialSourceBindingV1Schema.parse({
    v: 1,
    kind: 'provider_connection',
    connectionId: 'pc_source',
    connectionSecurityFingerprint: 'connection-security:v1:source',
    credentialSlotId: 'apiKey',
});
/** Two signatures over one content differ, so each content is signed once and compared as what was sent. */
const signaturesByContent = new Map<string, string>();
function authority(value = payload): SignedProviderBrokerModelRouteGrantV1 {
    const content = createProviderBrokerRouteGrantSigningInputV1(value);
    const valueBase64Url = signaturesByContent.get(content)
        ?? Buffer.from(signMlDsa65(Buffer.from(content), key.secretKey)).toString('base64url');
    signaturesByContent.set(content, valueBase64Url);
    return { payload: value, signature: { alg: 'ml-dsa-65', keyId: 'home', valueBase64Url } };
}
function resourceTestRelayAuthorization(
    binding: ProviderBrokerResourceTestRelayBindingV1,
): PeerTcpTunnelRelayAuthorizationV2 {
    return {
        payload: {
            v: 2,
            grantId: 'resource-test-relay-grant',
            accountId: 'custodian',
            targetMachineId: 'broker',
            flowKind: 'provider_broker',
            routeKind: 'server_relay',
            tunnelId: 'resource-test-tunnel',
            relaySocketId: 'relay-socket',
            providerBroker: binding,
            capProfileId: 'server-relay-v1',
            maxFrameBytes: 65_536,
            maxIdleMs: 10_000,
            maxDurationMs: 30_000,
            iat: 100,
            exp: 200,
            aud: 'happier-tcp-tunnel-relay-authorization',
        },
        signature: { alg: 'ml-dsa-65', keyId: 'home', valueBase64Url: 'AA' },
    };
}
const expected = { teamId: payload.teamId, resourceId: payload.resourceId, sourceRevision: payload.sourceRevision, brokerPlacementFingerprint: payload.brokerPlacementFingerprint, initiator: payload.initiator, target: payload.target, consumer: payload.consumer, application: payload.application };
const context = { authenticatedRemoteEndpointId: payload.initiator.endpointId, authority: authority(), expected };
const modelCatalog = (
    resolveCanonicalModelId: (modelId: string) => string | null = (modelId) => modelId,
    models: readonly string[] = ['gpt-5'],
) => ({ models: models.map((id) => ({ id })), resolveModel: (requestedModelId: string) => {
    const id = resolveCanonicalModelId(requestedModelId);
    return id && models.includes(id) ? { id } : null;
} });
const handlerSecurity = {
    resolveRequestPolicy: async () => ({
        resourceRevision: 7,
        sourceRevision: 'source-revision-7',
        application: payload.application,
        source: providerSource,
        policy: null,
        modelCatalog: modelCatalog(),
    }),
    createRequestId: () => 'request-1',
};
const request = { pathAndQuery: '/v1/chat/completions', method: 'POST' as const, headers: { authorization: 'Bearer upstream-secret', 'x-happier-machine-local-capability': 'local-secret', 'x-provider-header': 'preserved' }, body: new TextEncoder().encode(JSON.stringify({ model: 'gpt-5' })), timeoutMs: 5_000 };
function access(): ManagedProviderEndpointHttpAccess { return { endpointUrl: () => 'http://127.0.0.1:1234', request: vi.fn(async () => ({ ok: true, status: 200, statusText: 'OK', headers: {}, body: null })) }; }

describe('createProviderBrokerRequestHandler', () => {
    it('dispatches one admitted saved HTTP request directly with the source credential and configured team', async () => {
        const hits: Array<{ url: string; authorization: string | undefined; providerHeader: unknown }> = [];
        const upstream = createServer((incoming, response) => {
            hits.push({ url: incoming.url!, authorization: incoming.headers.authorization, providerHeader: incoming.headers['x-provider-header'] });
            incoming.resume();
            response.end('upstream reply');
        });
        upstream.listen(0, '127.0.0.1');
        await once(upstream, 'listening');
        onTestFinished(async () => {
            upstream.closeAllConnections();
            await new Promise<void>(resolve => upstream.close(() => resolve()));
        });
        const address = upstream.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP upstream');
        const acquireRequestCredential = vi.fn(async () => ({
            ...createProviderRedactionLease({ values: ['source-secret'] }),
            credential: { kind: 'httpHeader' as const, name: 'authorization', value: 'Bearer source-secret' },
            queryParameters: { teamId: 'configured-team' },
        }));
        const projection = await createProviderConnectionHttpTransport().open({
            applicationEndpointTemplateId: payload.application.endpointTemplateId,
            applicationBaseUrl: 'http://127.0.0.1/v1',
            endpoint: { normalizedUrl: `http://gateway.provider.invalid:${address.port}/gateway`, resolvedAddresses: ['127.0.0.1'], publicHeaders: {} },
            signal: new AbortController().signal,
            isCurrent: async () => true,
            acquireRequestCredential,
        });
        if (!projection) throw new Error('Expected opened Provider transport');
        onTestFinished(() => projection.cleanup());
        const admit = vi.fn(async () => ({ ok: true as const, access: projection.access, sourceMemberKey: 'member' }));
        const handle = createProviderBrokerRequestHandler({ shareAdmission: plainShareAdmission(), ...handlerSecurity, admit });

        const result = await handle({ context, request: {
            ...request, pathAndQuery: '/v1/chat/completions?teamId=caller&trace=a&teamId=other&trace=b',
        } });
        if (!result.ok) throw new Error(`Expected upstream response, got ${result.reasonCode}`);
        expect(new TextDecoder().decode(await readProviderBrokerResponseBody(result.response.body))).toBe('upstream reply');
        expect(hits).toHaveLength(1);
        expect(hits[0]).toMatchObject({ authorization: 'Bearer source-secret', providerHeader: 'preserved' });
        const target = new URL(hits[0]!.url, 'http://upstream.invalid');
        expect(target.pathname).toBe('/gateway/chat/completions');
        expect(target.searchParams.getAll('teamId')).toEqual(['configured-team']);
        expect(target.searchParams.getAll('trace')).toEqual(['a', 'b']);
        expect(admit).toHaveBeenCalledOnce();
        expect(acquireRequestCredential).toHaveBeenCalledOnce();
    });

    it('retains a typed source failure through an Account connection request', async () => {
        const failureCause = { phase: 'provider.credential_resolution', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null } as const;
        const handle = createProviderBrokerRequestHandler({ shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit: async () => ({ ok: false, reasonCode: 'resource_unavailable' }),
        });
        await expect(handle({ request, context: {
            kind: 'account_connection', authenticatedRemoteEndpointId: payload.initiator.endpointId,
            authority: { payload: { v: 2, grantId: 'account-grant', aud: 'happier-provider-broker-route-v2',
                issuedAt: 100, expiresAt: 200, homeId: 'home', accountId: 'requester', initiatorTokenEpoch: 0,
                source: { kind: 'account_connection', connectionId: ProviderConnectionIdSchema.parse('pc_source'),
                    expectedConnectionSecurityFingerprint: 'connection-security:v1:source',
                    expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:source' },
                initiator: payload.initiator, target: payload.target, consumer: payload.consumer, application: payload.application,
            }, signature: authority().signature },
            acquireSource: async () => { throw Object.assign(new Error('private source detail'), { failureCause }); },
            streamLifetime: { retire: async () => {}, close: async () => {} },
        } })).resolves.toMatchObject({ ok: false, reasonCode: 'broker_unavailable', failureCause });
    });

    it('retains the managed carrier size refusal for the broker HTTP writer', async () => {
        const handle = createProviderBrokerRequestHandler({ shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit: async () => ({ ok: true, sourceMemberKey: 'member', access: { endpointUrl: () => 'http://127.0.0.1:1234',
                request: async () => { throw new PluginError({ code: 'plugin_managed_service_request_too_large',
                    details: { resource: 'body_bytes', limit: 16 * 1024 * 1024, actual: 16 * 1024 * 1024 + 1 } }); } } }),
        });
        const result = await handle({ context, request });
        expect(result).toEqual({ ok: false, reasonCode: 'request_too_large' });
    });

    it('authorizes model-list metadata against current Home facts without request admission or provider access', async () => {
        const admit = vi.fn();
        const authorizeModelCatalog = vi.fn(async () => ({ ok: true as const }));
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit,
            authorizeModelCatalog,
            resolveRequestPolicy: async () => ({
                resourceRevision: 7,
                sourceRevision: 'source-revision-7',
                application: payload.application,
                source: providerSource,
                policy: {
                    allowedProtocolKinds: ['openai_chat_completions'],
                    allowedModelIds: ['allowed-model'],
                    reasoningEffort: null,
                },
                modelCatalog: modelCatalog((modelId) => modelId, ['gpt-5', 'allowed-model', 'denied-model']),
            }),
        });

        const result = await handle({
            context,
            request: { method: 'GET', pathAndQuery: '/v1/models' },
        });

        expect(result).toMatchObject({ ok: true, response: { status: 200 } });
        if (!result.ok || !result.response.body) throw new Error('expected model-list response body');
        expect(JSON.parse(new TextDecoder().decode(await new Response(await readProviderBrokerResponseBody(result.response.body)).arrayBuffer()))).toEqual({
            object: 'list',
            data: [{ id: 'allowed-model', object: 'model', created: 0, owned_by: 'happier' }],
        });
        expect(authorizeModelCatalog).toHaveBeenCalledWith({
            authorization: { kind: 'private', authority: authority() },
            expectedResourceRevision: 7,
            request: { method: 'GET', pathAndQuery: '/v1/models' },
        });
        expect(admit).not.toHaveBeenCalled();
    });

    it.each([
        { allowed: 'minimal', authorized: true, modelAllowed: true, expected: 'reasoning_effort_not_allowed' },
        { allowed: 'low', authorized: true, modelAllowed: true, expected: 'opened' },
        { allowed: 'minimal', authorized: false, modelAllowed: true, expected: 'session_not_active' },
        { allowed: 'low', authorized: true, modelAllowed: false, expected: 'opened', requestRefusal: 'model_not_allowed' },
        { allowed: 'low', authorized: true, modelAllowed: true, expected: 'opened', requestRefusal: 'route_not_allowed' },
    ])('returns $expected on a private Session endpoint request', async ({ allowed, authorized, modelAllowed, expected, requestRefusal }) => {
        const acquireSource = vi.fn(async () => ({ access: access(), sourceMemberKey: 'member' }));
        const requestPolicySnapshot = {
            resourceRevision: 7,
            source: providerSource,
            policy: {
                allowedProtocolKinds: [requestRefusal === 'route_not_allowed' ? 'openai_responses' : 'openai_chat_completions'],
                allowedModelIds: [modelAllowed ? 'gpt-5' : 'another-model'],
                reasoningEffort: { allowedValues: [allowed], defaultValue: allowed },
            },
        } satisfies ProviderBrokerRequestPolicyProjectionV1;
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit: vi.fn(),
            authorizeModelCatalog: async () => authorized
                ? { ok: true, requestPolicySnapshot } : { ok: false, reasonCode: 'session_not_active' },
            resolveRequestPolicy: async ({ authorizedResource }) => ({
                ...await handlerSecurity.resolveRequestPolicy(),
                ...(authorizedResource ?? requestPolicySnapshot),
            }),
        });
        const result = await handle({
            context: { ...context, streamLifetime: { acquireSource, retire: async () => {}, close: async () => {} } },
            request: { method: 'GET', pathAndQuery: '/v1/_happier/provider-broker/endpoint', headers: {
                'x-happier-provider-model-id': 'gpt-5',
                'x-happier-provider-broker-runnable-efforts': encodeURIComponent(JSON.stringify(['low', 'medium', 'high'])),
            } },
        });
        if (expected === 'opened') {
            expect(result).toMatchObject({ ok: true, response: { status: 204 } });
            expect(acquireSource).toHaveBeenCalledOnce();
            if (requestRefusal) {
                await expect(handle({ context, request })).resolves.toEqual({ ok: false, reasonCode: requestRefusal });
            }
        } else {
            expect(acquireSource).not.toHaveBeenCalled();
            expect(result).toMatchObject({ ok: false, reasonCode: expected });
            if (expected === 'reasoning_effort_not_allowed') {
                expect(result).toMatchObject({ failureCause: { errorCode: expected, reasoningEffort: {
                    allowedValues: ['minimal'], runnableValues: ['low', 'medium', 'high'],
                } } });
                if (result.ok) throw new Error('expected broker refusal');
                const responseHeaders = new Headers();
                let response: Response | undefined;
                writeProviderBrokerApplicationFailure({
                    header: (name, value) => responseHeaders.set(name, value),
                    code: status => ({ send: body => { response = new Response(JSON.stringify(body), { status, headers: responseHeaders }); } }),
                }, result);
                const error = await readProviderBrokerEndpointUrl({
                    localOrigin: 'http://127.0.0.1:1', headers: {}, signal: new AbortController().signal,
                    fetchImpl: async () => { if (!response) throw new Error('expected HTTP refusal'); return response; },
                }).catch(error => error);
                if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw error;
                const launch = projectSessionSpawnFailure({
                    errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK', errorMessage: 'runner exited', agentId: 'claude',
                    errorDetail: { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK',
                        message: 'runner exited', failureCause: error.failureCause },
                });
                expect(launch).toMatchObject({ type: 'error', retryable: false,
                    launchError: { code: expected, failureCause: { actionCause: result.failureCause } } });
                if (launch.code !== 'spawn_failed') throw new Error('expected typed launch error');
                expect(launch.launchError?.message).toContain('Claude can run Low, Medium, High');
            } else {
                expect(result).not.toHaveProperty('failureCause');
            }
        }
    });

    it('uses the UTF-8 model header exactly and refuses conflicting or malformed alternatives', async () => {
        const modelId = 'Vendor/模型';
        const acquireSource = vi.fn(async () => ({ access: access(), sourceMemberKey: 'member' }));
        const requestPolicySnapshot = {
            resourceRevision: 7,
            source: providerSource,
            policy: null,
        } satisfies ProviderBrokerRequestPolicyProjectionV1;
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit: vi.fn(),
            authorizeModelCatalog: async () => ({ ok: true, requestPolicySnapshot }),
            resolveRequestPolicy: async ({ authorizedResource }) => ({
                ...await handlerSecurity.resolveRequestPolicy(),
                ...(authorizedResource ?? requestPolicySnapshot),
                modelCatalog: modelCatalog((candidate) => candidate === modelId ? modelId : null, [modelId]),
            }),
        });
        const endpointRequest = (headers: Record<string, string>) => handle({
            context: { ...context, streamLifetime: { acquireSource, retire: async () => {}, close: async () => {} } },
            request: { method: 'GET', pathAndQuery: '/v1/_happier/provider-broker/endpoint', headers },
        });

        await expect(endpointRequest({ ['x-happier-provider-model-id-utf8']: encodeURIComponent(modelId) }))
            .resolves.toMatchObject({ ok: true, response: { status: 204 } });
        expect(acquireSource).toHaveBeenCalledOnce();
        await expect(endpointRequest({
            'x-happier-provider-model-id': modelId,
            ['x-happier-provider-model-id-utf8']: encodeURIComponent('Vendor/other'),
        })).resolves.toEqual({ ok: false, reasonCode: 'model_not_allowed' });
        await expect(endpointRequest({ ['x-happier-provider-model-id-utf8']: 'Vendor%ZZ' }))
            .resolves.toEqual({ ok: false, reasonCode: 'model_not_allowed' });
        expect(acquireSource).toHaveBeenCalledOnce();
    });

    it.each([
        { unavailable: 'authorized policy', cause: 'provider_catalog_unavailable' },
        { unavailable: 'custodian catalog', cause: 'provider_catalog_unavailable' },
        { unavailable: 'source runtime', cause: 'provider_endpoint_unavailable' },
        { unavailable: 'declared endpoint', cause: 'provider_endpoint_unavailable' },
    ])('carries a missing $unavailable from private endpoint discovery to Session launch', async ({ unavailable, cause }) => {
        const requestPolicySnapshot = { resourceRevision: 7, source: providerSource, policy: null };
        const admit = vi.fn();
        const requestProvider = vi.fn();
        const acquireSource = async () => unavailable === 'source runtime' ? null : {
            access: { endpointUrl: () => null, request: requestProvider }, sourceMemberKey: 'member',
        };
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit,
            authorizeModelCatalog: async () => unavailable === 'authorized policy'
                ? { ok: true } : { ok: true, requestPolicySnapshot },
            resolveRequestPolicy: async () => unavailable === 'custodian catalog'
                ? null : await handlerSecurity.resolveRequestPolicy(),
        });
        const result = await handle({
            context: { ...context, streamLifetime: { acquireSource, retire: async () => {}, close: async () => {} } },
            request: { method: 'GET', pathAndQuery: '/v1/_happier/provider-broker/endpoint', headers: {
                'x-happier-provider-model-id': 'gpt-5',
            } },
        });
        if (result.ok) throw new Error('expected broker refusal');
        const responseHeaders = new Headers();
        let response: Response | undefined;
        writeProviderBrokerApplicationFailure({
            header: (name, value) => responseHeaders.set(name, value),
            code: status => ({ send: body => { response = new Response(JSON.stringify(body), { status, headers: responseHeaders }); } }),
        }, result);
        const error = await readProviderBrokerEndpointUrl({
            localOrigin: 'http://127.0.0.1:1', headers: {}, signal: new AbortController().signal,
            fetchImpl: async () => { if (!response) throw new Error('expected HTTP refusal'); return response; },
        }).catch(error => error);
        if (!(error instanceof SessionTeamCredentialLaunchUnavailableError)) throw error;
        const launch = projectSessionSpawnFailure({
            errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK', errorMessage: 'runner exited', agentId: 'claude',
            errorDetail: { kind: 'launch_error', code: 'CHILD_EXITED_BEFORE_WEBHOOK',
                message: 'runner exited', failureCause: error.failureCause },
        });
        expect(launch).toMatchObject({ type: 'error', code: 'spawn_failed', launchError: {
            code: 'resource_unavailable', failureCause: { actionCause: {
                phase: 'providers.team_credential.broker_endpoint', errorCode: cause,
            } },
        } });
        expect(admit).not.toHaveBeenCalled();
        expect(requestProvider).not.toHaveBeenCalled();
    });

    it('fails closed when current Home facts no longer authorize model-list metadata', async () => {
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit: vi.fn(),
            authorizeModelCatalog: async () => ({ ok: false as const, reasonCode: 'session_not_active' as const }),
        });
        await expect(handle({
            context,
            request: { method: 'GET', pathAndQuery: '/v1/models' },
        })).resolves.toEqual({ ok: false, reasonCode: 'session_not_active' });
    });

    it('authenticates a resource-test carrier binding before current Home admission and dispatch', async () => {
        const endpoint = access();
        const resourceTestBinding = {
            v: 1 as const,
            kind: 'resource_test' as const,
            teamId: 'team',
            resourceId: 'resource',
            requestId: 'resource-test-request',
            actorAccountId: 'actor-account',
            expectedResourceRevision: 7,
            application: payload.application,
            source: providerSource,
            verifiedCredentialEvidence: {
                v: 1 as const,
                evidence: [{ kind: 'home_method' as const, methodId: 'email_password' }],
            },
        };
        const admitResourceTest = vi.fn(async () => ({ ok: true as const, access: endpoint }));
        const relayAuthorization = resourceTestRelayAuthorization(resourceTestBinding);
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit: vi.fn(),
            resolveResourceTestRequestPolicy: async () => ({
                resourceRevision: 7,
                policy: null,
                application: payload.application,
                modelCatalog: modelCatalog(),
            }),
            admitResourceTest,
        });
        await expect(handle({
            context: { kind: 'external', binding: resourceTestBinding, relayAuthorization },
            carrierRequest: {
                v: 1,
                kind: 'resource_test',
                requestId: resourceTestBinding.requestId,
                teamId: resourceTestBinding.teamId,
                resourceId: resourceTestBinding.resourceId,
                route: 'chat_completions',
                method: 'POST',
                pathAndQuery: '/v1/chat/completions',
                bodyBase64: Buffer.from(JSON.stringify({ model: 'gpt-5' })).toString('base64'),
            },
            request,
        })).resolves.toEqual({ ok: true, response: expect.any(Object) });
        expect(admitResourceTest).toHaveBeenCalledWith(expect.objectContaining({
            binding: resourceTestBinding,
            relayAuthorization,
            expectedResourceRevision: 7,
            application: payload.application,
            requestFacts: expect.objectContaining({
                routeKind: 'openai_chat_completions',
                modelId: 'gpt-5',
            }),
        }));
        expect(endpoint.request).toHaveBeenCalledWith(expect.objectContaining({
            headers: { 'x-provider-header': 'preserved' },
        }));
    });

    it('rejects a resource test when the current application differs from its signed binding', async () => {
        const binding = {
            v: 1 as const,
            kind: 'resource_test' as const,
            teamId: 'team', resourceId: 'resource', requestId: 'request-test',
            actorAccountId: 'actor', expectedResourceRevision: 7,
            application: payload.application,
            source: providerSource,
        };
        const admitResourceTest = vi.fn();
        const relayAuthorization = resourceTestRelayAuthorization(binding);
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit: vi.fn(),
            resolveResourceTestRequestPolicy: async () => ({
                resourceRevision: 7,
                policy: null,
                application: { ...payload.application, endpointTemplateId: 'different-endpoint' },
                modelCatalog: modelCatalog(),
            }),
            admitResourceTest,
        });
        await expect(handle({
            context: { kind: 'external', binding, relayAuthorization },
            carrierRequest: {
                v: 1, kind: 'resource_test', requestId: binding.requestId,
                teamId: binding.teamId, resourceId: binding.resourceId,
                route: 'chat_completions', method: 'POST',
                pathAndQuery: '/v1/chat/completions',
                bodyBase64: Buffer.from('{}').toString('base64'),
            },
            request,
        })).resolves.toEqual({ ok: false, reasonCode: 'resource_unavailable' });
        expect(admitResourceTest).not.toHaveBeenCalled();
    });

    it('uses carrier-admitted authority, checks Home activity, strips auth, and delegates', async () => {
        const endpoint = access();
        const admit = vi.fn(async () => ({ ok: true as const, access: endpoint, sourceMemberKey: 'member' }));
        const handle = createProviderBrokerRequestHandler({ shareAdmission: plainShareAdmission(), ...handlerSecurity, admit });
        await expect(handle({ context, request })).resolves.toEqual({ ok: true, response: expect.any(Object) });
        expect(admit).toHaveBeenCalledTimes(1);
        expect(admit).toHaveBeenCalledWith(expect.objectContaining({
            authority: authority(),
            expectedResourceRevision: 7,
            requestId: 'request-1',
            request: expect.objectContaining({ headers: { 'x-provider-header': 'preserved' } }),
            requestFacts: expect.objectContaining({
                generation: true,
                routeKind: 'openai_chat_completions',
                modelId: 'gpt-5',
            }),
        }));
        expect(endpoint.request).toHaveBeenCalledWith(expect.objectContaining({ pathAndQuery: request.pathAndQuery, headers: { 'x-provider-header': 'preserved' } }));
        const sent = vi.mocked(endpoint.request).mock.calls[0]![0];
        expect(sent.headers).not.toHaveProperty('authorization');
        expect(sent.headers).not.toHaveProperty('x-happier-machine-local-capability');
    });

    it('strips authentication headers case-insensitively while retaining ordinary provider headers', async () => {
        const endpoint = access();
        const handle = createProviderBrokerRequestHandler({ shareAdmission: plainShareAdmission(), ...handlerSecurity, admit: async () => ({ ok: true as const, access: endpoint, sourceMemberKey: 'member' }) });
        await handle({ context, request: { ...request, headers: { Authorization: 'Bearer secret', 'X-API-KEY': 'secret', 'Content-Length': '999', 'X-Provider-Header': 'kept' } } });
        expect(vi.mocked(endpoint.request).mock.calls[0]![0].headers).toEqual({ 'x-provider-header': 'kept' });
    });
    it('does not call the managed provider when current Home admission denies the request', async () => {
        const endpoint = access();
        const handle = createProviderBrokerRequestHandler({ shareAdmission: plainShareAdmission(), ...handlerSecurity, admit: async () => ({ ok: false as const, reasonCode: 'resource_forbidden' as const }) });
        await expect(handle({ context, request })).resolves.toEqual({ ok: false, reasonCode: 'resource_forbidden' });
        expect(endpoint.request).not.toHaveBeenCalled();
    });

    it('rejects a request route that does not match the signed application protocol', async () => {
        const endpoint = access();
        const admit = vi.fn(async () => ({ ok: true as const, access: endpoint, sourceMemberKey: 'member' }));
        const handle = createProviderBrokerRequestHandler({ shareAdmission: plainShareAdmission(), ...handlerSecurity, admit });
        await expect(handle({
            context,
            request: {
                ...request,
                pathAndQuery: '/v1/responses',
                body: new TextEncoder().encode(JSON.stringify({ model: 'gpt-5' })),
            },
        })).resolves.toEqual({ ok: false, reasonCode: 'route_not_allowed' });
        expect(admit).not.toHaveBeenCalled();
        expect(endpoint.request).not.toHaveBeenCalled();
    });

    it('fails closed when the current resource policy projection is unavailable', async () => {
        const endpoint = access();
        const admit = vi.fn(async () => ({ ok: true as const, access: endpoint, sourceMemberKey: 'member' }));
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            resolveRequestPolicy: async () => null,
            admit,
        });
        await expect(handle({ context, request })).resolves.toEqual({
            ok: false,
            reasonCode: 'resource_unavailable',
        });
        expect(admit).not.toHaveBeenCalled();
        expect(endpoint.request).not.toHaveBeenCalled();
    });

    it('rejects a stream when its signed exact selection is stale at the current catalog owner', async () => {
        const endpoint = access();
        const admit = vi.fn(async () => ({ ok: true as const, access: endpoint, sourceMemberKey: 'member' }));
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            resolveRequestPolicy: async () => ({
                resourceRevision: 7,
                sourceRevision: 'replacement-source-revision',
                application: payload.application,
                source: providerSource,
                policy: null,
                modelCatalog: modelCatalog(),
            }),
            admit,
        });

        await expect(handle({ context, request })).resolves.toEqual({
            ok: false,
            reasonCode: 'resource_changed',
        });
        expect(admit).not.toHaveBeenCalled();
        expect(endpoint.request).not.toHaveBeenCalled();
    });

    it('does not consume admission or forward when strict body policy rejects', async () => {
        const endpoint = access();
        const admit = vi.fn(async () => ({ ok: true as const, access: endpoint, sourceMemberKey: 'member' }));
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            resolveRequestPolicy: async () => ({
                resourceRevision: 7,
                sourceRevision: 'source-revision-7',
                application: payload.application,
                source: providerSource,
                policy: {
                    allowedProtocolKinds: ['openai_chat_completions'],
                    allowedModelIds: ['allowed-model'],
                    reasoningEffort: null,
                },
                modelCatalog: modelCatalog(),
            }),
            admit,
        });
        await expect(handle({ context, request })).resolves.toEqual({
            ok: false,
            reasonCode: 'model_not_allowed',
        });
        expect(admit).not.toHaveBeenCalled();
        expect(endpoint.request).not.toHaveBeenCalled();
    });

    it('consumes the current catalog resolver before Home admission and provider dispatch', async () => {
        const endpoint = access();
        const admit = vi.fn(async () => ({ ok: true as const, access: endpoint, sourceMemberKey: 'member' }));
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            resolveRequestPolicy: async () => ({
                resourceRevision: 7,
                sourceRevision: 'source-revision-7',
                application: payload.application,
                source: providerSource,
                policy: {
                    allowedProtocolKinds: ['openai_chat_completions'],
                    allowedModelIds: ['gpt-5'],
                    reasoningEffort: null,
                },
                modelCatalog: modelCatalog(
                    (modelId: string) => modelId === 'model-alias' || modelId === 'gpt-5' ? 'gpt-5' : null,
                    ['gpt-5'],
                ),
            }),
            admit,
        });
        await expect(handle({
            context,
            request: {
                ...request,
                body: new TextEncoder().encode(JSON.stringify({ model: 'model-alias' })),
            },
        })).resolves.toEqual({ ok: true, response: expect.any(Object) });
        expect(admit).toHaveBeenCalledWith(expect.objectContaining({
            requestFacts: expect.objectContaining({ modelId: 'gpt-5' }),
        }));
        expect(endpoint.request).toHaveBeenCalledTimes(1);
    });

    it('keeps concurrent stream authority, target access, and headers isolated', async () => {
        const secondPayload: ProviderBrokerModelRouteGrantPayloadV1 = {
            ...payload,
            grantId: 'grant-2',
            resourceId: 'resource-2',
            initiator: { accountId: 'requester-2', machineId: 'worker-2', endpointId: 'c'.repeat(64) },
            consumer: { kind: 'execution_run', executionRunId: 'run-2' },
            executionRunOccurrenceId: 'occurrence-2',
        };
        const firstAccess = access();
        const secondAccess = access();
        const admit = vi.fn(async ({ authority: admitted }: Parameters<Parameters<typeof createProviderBrokerRequestHandler>[0]['admit']>[0]) => ({
            ok: true as const,
            sourceMemberKey: 'member',
            access: admitted.payload.resourceId === payload.resourceId ? firstAccess : secondAccess,
        }));
        const handle = createProviderBrokerRequestHandler({ shareAdmission: plainShareAdmission(), ...handlerSecurity, admit });
        const secondExpected = {
            teamId: secondPayload.teamId,
            resourceId: secondPayload.resourceId,
            sourceRevision: secondPayload.sourceRevision,
            brokerPlacementFingerprint: secondPayload.brokerPlacementFingerprint,
            initiator: secondPayload.initiator,
            target: secondPayload.target,
            consumer: secondPayload.consumer,
            application: secondPayload.application,
        };
        await Promise.all([
            handle({ context, request: { ...request, headers: { authorization: 'Bearer first', 'x-request': 'first' } } }),
            handle({ context: { authenticatedRemoteEndpointId: secondPayload.initiator.endpointId, authority: authority(secondPayload), expected: secondExpected }, request: { ...request, headers: { authorization: 'Bearer second', 'x-request': 'second' } } }),
        ]);
        expect(firstAccess.request).toHaveBeenCalledWith(expect.objectContaining({ headers: { 'x-request': 'first' } }));
        expect(secondAccess.request).toHaveBeenCalledWith(expect.objectContaining({ headers: { 'x-request': 'second' } }));
        expect(admit.mock.calls.map(([value]) => [value.authority.payload.resourceId, value.authority.payload.initiator.accountId])).toEqual([
            ['resource', 'requester'],
            ['resource-2', 'requester-2'],
        ]);
    });

    it('authorizes one filtered external model listing once across all its applications', async () => {
        const authorizeModelCatalog = vi.fn(async () => ({ ok: true as const }));
        const handle = createProviderBrokerRequestHandler({
            shareAdmission: plainShareAdmission(), ...handlerSecurity,
            admit: vi.fn(),
            admitExternal: vi.fn(),
            authorizeModelCatalog,
            resolveExternalRequestPolicy: async (): Promise<ProviderBrokerExternalRequestPolicySnapshot> => ({
                kind: 'model_catalog',
                resourceRevision: 7,
                applications: [
                    { implementationIdentity: payload.application.implementationIdentity, endpointTemplateId: payload.application.endpointTemplateId, protocol: 'openai-chat', agentTargetKey: 'codex' },
                    { implementationIdentity: payload.application.implementationIdentity, endpointTemplateId: payload.application.endpointTemplateId, protocol: 'openai-responses', agentTargetKey: 'codex' },
                    { implementationIdentity: payload.application.implementationIdentity, endpointTemplateId: payload.application.endpointTemplateId, protocol: 'anthropic', agentTargetKey: 'claude' },
                ],
                policy: {
                    allowedProtocolKinds: ['openai_chat_completions', 'openai_responses', 'anthropic_messages'],
                    allowedModelIds: ['gpt-5'],
                    reasoningEffort: null,
                },
                modelCatalog: modelCatalog((modelId) => modelId, ['gpt-5', 'hidden-model']),
            }),
        });

        const result = await handle({
            context: {
                kind: 'external',
                binding: {
                    v: 1,
                    kind: 'external_api_key',
                    requestId: 'req-1',
                    operationId: null,
                    brokerPlacementFingerprint: 'c'.repeat(64),
                    teamId: 'team-1',
                    resourceId: 'resource-1',
                    externalApiKeyId: 'key-1',
                    assignedAccountId: 'account-1',
                    assignedTeamMembershipId: 'member-1',
                },
            },
            carrierRequest: {
                v: 1,
                requestId: 'req-1',
                teamId: 'team-1',
                resourceId: 'resource-1',
                caller: {
                    kind: 'external_api_key',
                    keyId: 'key-1',
                    assignedAccountId: 'account-1',
                    assignedTeamMembershipId: 'member-1',
                },
                route: 'models',
                method: 'GET',
                pathAndQuery: '/v1/models',
                headers: {},
                bodyBase64: null,
            },
            request: { method: 'GET', pathAndQuery: '/v1/models' },
        });

        expect(result).toMatchObject({ ok: true, response: { status: 200 } });
        if (!result.ok) throw new Error(result.reasonCode);
        expect(await new Response(await readProviderBrokerResponseBody(result.response.body)).json()).toMatchObject({
            data: [{ id: 'gpt-5' }],
        });
        expect(authorizeModelCatalog).toHaveBeenCalledOnce();
    });
});
