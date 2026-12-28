import { expect, it, vi } from 'vitest';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { cursorPortableAccountRuntime } from '../../../../../../packages/plugins/cursor/src/connectedAccounts/portableRuntime';
import { createStablePluginConnectedAccountsHost } from '../invocation/services/connectedAccounts';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { CURSOR_CLOUD_ACCOUNT_SERVICE, CURSOR_CLOUD_SESSION_PURPOSE } from '../../../../../../packages/plugins/cursor/src/agent/cloudIdentity';
import { CURSOR_CLOUD_ORIGIN } from '../../../../../../packages/plugins/cursor/src/agent/connectedAccount';
import { PLUGIN_MANIFEST as cursorManifest } from '../../../../../../packages/plugins/cursor/src/manifest';
import { createCursorAgentRuntime } from '../../../../../../packages/plugins/cursor/src/agent/runtime/engine';
import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import type { ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { cloudflareConnectedAccountRuntime } from '../../../../../../packages/plugins/deploy-cloudflare/src/connectedAccounts/runtime';
import { PluginAgentContributionV2Schema, type QualifiedConnectedAccountGroupV4, type QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createPurposeTargetResolver } from '@/daemon/connectedServices/purposeBindings/resolveTarget';
import { createPluginInvocationServiceBinding } from '../invocation/services/factory';
import { createUnavailablePluginServices } from '../invocation/services/unavailable';
import { createStablePluginHttpHost } from './service';
import type { PluginInvocationServiceBinding } from '../invocation/services/types';
import { createConnectedAccountPluginHttpPurposeHost } from './connectedAccountPurpose';
import { logger } from '@/ui/logger';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

it.each(['owner', 'origin', 'method', 'stream-withdrawal', 'stream-materialization-failure', 'invocation-withdrawal', 'cloudflare-expiry',
    'cancelled-seed', 'cancelled-fragment', 'cancelled-stream-seed', 'cancelled-stream-fragment',
    'request-failure', 'stream-request-failure', 'request-dispatcher-failure',
    'authored-request-failure', 'authored-stream-failure',
    'cursor-first-refused', 'cursor-follow-up-refused', 'cursor-response-lost', 'cursor-read-refused'] as const)('keeps issued credential custody at the HTTP owner (%s)', async scenario => {
    const cursor = scenario.startsWith('cursor-');
    const purpose = cursor ? CURSOR_CLOUD_SESSION_PURPOSE : { consumer: { pluginId: 'acme.purpose', localId: 'read' }, purpose: 'read-api' };
    const { consumer } = purpose;
    const { pluginId } = consumer;
    const service = cursor ? CURSOR_CLOUD_ACCOUNT_SERVICE : { pluginId, localId: 'platform' };
    const account = { service, accountId: 'recorded-linker' };
    const origin = cursor ? CURSOR_CLOUD_ORIGIN
        : scenario === 'cloudflare-expiry' ? 'https://api.cloudflare.com' : 'https://api.example.test';
    const secret = 'private-"credential\\value';
    const revision = 'csr_abcdefghijklmnopqrstuv';
    const profile: QualifiedConnectedAccountProfileV4 = { ref: account, status: 'connected',
        authenticationModeId: 'token', revisionSemantics: 'revisioned', credentialRevision: revision,
        configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null,
        displayName: 'Recorded linker', scopes: [] };
    const unexpected = async (): Promise<never> => { throw new Error('No selection or inventory writes'); };
    const acquisitionFailure = new Error('Synthetic acquisition failure');
    // The host answers an unclassified adapter failure with a code and a cause, never with the adapter's own words.
    const reportedAcquisitionFailure = { code: 'action_failed', message: 'Connected Account materialization failed',
        data: { failureCause: { phase: 'connected_accounts.materialize', errorCode: 'action_failed' } } };
    let acquisitions = 0;
    let sends = 0;
    let available = true;
    const invalidations = new Set<() => void>();
    const owner = createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [{ purpose, target: { kind: 'account', account } }] }),
            update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected,
        resolveTarget: createPurposeTargetResolver({ available: true,
            resolveService: async () => ({ service, authentication: { defaultModeId: 'token', modes: [{
                id: 'token', kind: 'manual', outcomeReconciliation: 'none',
                fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
            }] } }), listAccounts: async () => available ? [profile] : [],
        }),
        resolveCredentialRevision: async () => revision,
        materializeAccount: async ({ request, credentialRevisionBasis }) => {
            acquisitions++;
            if (scenario === 'stream-materialization-failure' || scenario === 'cancelled-fragment'
                || scenario === 'cancelled-stream-fragment') throw acquisitionFailure;
            expect(request).toEqual({ kind: 'httpHeaders', origin: origin, headerNames: ['authorization'] });
            credentialRevisionBasis?.captureCredentialRevision(revision);
            if (scenario === 'cloudflare-expiry') {
                return cloudflareConnectedAccountRuntime.materialize(
                    request,
                    {
                        plugin: { id: service.pluginId, version: '1.0.0' },
                        contribution: { id: service.localId, qualifiedId: `${service.pluginId}/${service.localId}` },
                        surface: 'cli', invokedAtMs: Date.now(), account,
                        signal: new AbortController().signal,
                        configuration: { target: { kind: 'account', account, modeId: 'oauth' }, revision: 'configuration-1', values: {},
                            getSecret: async () => null },
                        credentials: { get: async key => key === 'token' ? 'synthetic-cloudflare-access-token' : String(2_000) },
                        // This read-only provider callback has only the external HTTP boundary; other services are unreachable.
                        services: { http: createPluginHttpFixture({ request: unexpected }) } as ConnectedAccountReadContext['services'],
                    },
                );
            }
            return { kind: 'httpHeaders', headers: { authorization: `Bearer ${secret}` } };
        }, projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
        subscribeInvalidations(listener) {
            invalidations.add(listener);
            return { dispose() { invalidations.delete(listener); } };
        },
    });
    const host = createConnectedAccountPluginHttpPurposeHost(owner, { registerRawForRedaction() {
        // Publication to the log-redaction boundary occurs after materialization's
        // final owner check, but before this HTTP adapter receives the credential.
        if (scenario === 'stream-withdrawal' && available) {
            available = false;
            for (const listener of invalidations) listener();
        }
    } });
    const invocationAbort = new AbortController();
    const seed = { plugin: { id: pluginId, version: '1.0.0' }, contribution: { id: consumer.localId, qualifiedId: cursor ? `${pluginId}/${consumer.localId}` : `${pluginId}/actions/read` },
        occurrenceId: 'purpose-occurrence', correlationId: 'purpose-operation', surface: cursor ? 'agent' as const : 'cli' as const,
        signal: invocationAbort.signal, isOccurrenceCurrent: () => true };
    const base = createPluginInvocationServiceBinding(seed.occurrenceId, 'purpose');
    const serviceBinding: PluginInvocationServiceBinding = { ...base,
        connectedAccountScopes: [{ purpose: purpose.purpose, serviceRefs: [service], operations: ['use'], materializationKinds: ['httpHeaders'] }],
    };
    if (cursor) {
        const agentId = 'bc-00000000-0000-0000-0000-000000000001';
        const firstPath = '/v1/agents';
        const followUpPath = `${firstPath}/${agentId}/runs`;
        const followUp = scenario === 'cursor-follow-up-refused';
        const lost = scenario === 'cursor-response-lost';
        const readsCursor = scenario === 'cursor-read-refused';
        const refusedPath = readsCursor ? null : followUp ? followUpPath : firstPath;
        let runReadStatus = 200;
        const submissions: { path: string; authorization: string | null }[] = [];
        const adapter = createFetchPluginHttpRuntime(async (url, init) => {
            const path = new URL(url).pathname;
            if (init?.method === 'POST') {
                submissions.push({ path, authorization: new Headers(init.headers).get('authorization') });
                if (path === refusedPath) {
                    if (lost) throw new TypeError('Connection lost after dispatch');
                    return Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 });
                }
                return Response.json({ agent: { id: agentId }, run: { id: 'run-one', agentId, status: 'CREATING' } });
            }
            if (path === '/v1/environments/saved-one') return Response.json({ id: 'saved-one', name: 'Named environment' });
            if (readsCursor && path === followUpPath + '/run-one') {
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${secret}`);
                return Response.json({ id: 'run-one', agentId, status: 'RUNNING' }, { status: runReadStatus });
            }
            if (path.endsWith('/stream')) return new Response(
                readsCursor ? '' : 'event: result\ndata: {"runId":"run-one","status":"FINISHED","text":"First reply"}\n\n',
                { headers: { 'content-type': 'text/event-stream' } },
            );
            if (path.endsWith('/usage')) return Response.json({ runs: [] });
            throw new Error(`Unexpected Cursor Cloud request ${path}`);
        });
        const services = { ...createUnavailablePluginServices(),
            http: createStablePluginHttpHost({ adapter, purposeHost: host }).bind(seed, serviceBinding) };
        const agent = PluginAgentContributionV2Schema.parse(cursorManifest.contributes.agents?.find(agent => agent.id === consumer.localId));
        const fixture = createAcpSessionRuntimeContextFixture({ agent, pluginId, sessionId: 'session',
            directory: '/fixture', signal: seed.signal, services,
            protocols: { acp: { open: unexpected, openExecutionRunConversationV1: unexpected } } });
        const runtime = createCursorAgentRuntime({ plugin: fixture.context.plugin, agent, signal: seed.signal });
        try {
            const descriptor = runtime.sessions.resolveCloudSourceDescriptor({ kind: 'environment', selection: { savedEnvironmentId: 'saved-one' } });
            if (!descriptor) throw new Error('Expected a Cursor cloud runtime descriptor');
            const session = await runtime.sessions.open({ kind: 'create', sessionId: 'session', cwd: '/fixture',
                runtimeDescriptorV1: descriptor, connectedAccounts: [{ purpose: purpose.purpose, account }] }, fixture.context);
            try {
                const events: AgentSessionRuntimeEvent[] = [];
                session.watch(event => events.push(event));
                const send = (id: string) => session.send({ inputIds: [id], input: { text: 'Prompt' }, delivery: { kind: 'newTurn', turnId: id } });
                if (readsCursor) {
                    await expect(send('tested')).resolves.toEqual({ status: 'admitted' });
                    if (!session.readCloudTranscript) throw new Error('Expected a Cursor cloud transcript reader');
                    const read = session.readCloudTranscript.bind(session, { after: null, signal: seed.signal });
                    const progress = () => events.filter(event => event.kind === 'turn-progress').at(-1);

                    runReadStatus = 503;
                    await expect(read()).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'cursor_cloud_http_failed' } });
                    expect(progress()).toMatchObject({ turnId: 'tested', retry: { reason: 'server_error' } });

                    runReadStatus = 401;
                    await expect(read()).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'credential_unavailable' } });
                    expect(progress()).toMatchObject({ turnId: 'tested', retry: { reason: 'authentication_required' } });

                    runReadStatus = 200;
                    await expect(read()).resolves.toEqual({ status: 'replay', events: [], nextCursor: null });
                    expect(progress()).not.toHaveProperty('retry');
                    expect(events.some(event => event.kind === 'turn-failed' || event.kind === 'turn-complete')).toBe(false);
                    expect(submissions).toEqual([{ path: firstPath, authorization: `Bearer ${secret}` }]);
                    return;
                }
                if (followUp) {
                    await expect(send('first')).resolves.toEqual({ status: 'admitted' });
                    expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'first' }));
                }
                const result = await send('tested');
                expect(submissions).toEqual((followUp ? [firstPath, followUpPath] : [firstPath])
                    .map(path => ({ path, authorization: `Bearer ${secret}` })));
                if (lost) {
                    expect(result).toEqual({ status: 'admitted' });
                    expect(events).toContainEqual(expect.objectContaining({ kind: 'input-custody-unknown', inputIds: ['tested'],
                        issue: expect.objectContaining({ code: 'outcome_unknown' }) }));
                } else {
                    expect(result).toMatchObject({ status: 'rejected', diagnostic: { code: 'credential_unavailable' } });
                    expect(events).toContainEqual(expect.objectContaining({ kind: 'input-rejected', inputIds: ['tested'],
                        diagnostic: expect.objectContaining({ code: 'credential_unavailable' }) }));
                }
            } finally { await session.dispose(); }
        } finally { await fixture.dispose(); }
        return;
    }
    if (scenario === 'authored-request-failure' || scenario === 'authored-stream-failure') {
        const failureCause = { phase: 'plugin.http.execute', errorClass: 'Error', errorCode: 'EACCES', httpStatus: 403 } as const;
        const details = { nativeCause: { localCause: 'native_options_changed' } };
        const input = { seed, serviceBinding, signal: seed.signal,
            request: { url: origin + '/projects', method: 'GET', redirect: 'error', credentialBinding: {
                kind: 'connectedAccountPurpose', purpose: purpose.purpose, origin, method: 'GET', headerNames: ['authorization'],
            } } satisfies Parameters<typeof host.request>[0]['request'],
            async execute(): Promise<never> { sends++; throw new PluginError({ code: 'credential_unavailable',
                message: 'Sign in to the selected cloud account.', details, failureCause, remediation: { kind: 'retry' },
                diagnostics: [{ code: 'native_diagnostic', severity: 'error', details: { privateOutput: secret } }],
            }, { cause: new Error(secret) }); },
        };
        let failure: unknown;
        try { await (scenario === 'authored-request-failure' ? host.request(input) : host.requestStream(input)); }
        catch (error) { failure = error; }
        expect(failure).toMatchObject({ code: 'credential_unavailable', message: 'Sign in to the selected cloud account.',
            data: { details, failureCause, remediation: { kind: 'retry' } } });
        expect(JSON.stringify(failure)).not.toContain(secret);
        expect(acquisitions).toBe(1);
        expect(sends).toBe(1);
        return;
    }
    if (scenario === 'request-failure' || scenario === 'stream-request-failure' || scenario === 'request-dispatcher-failure') {
        // The file-log sink and HTTP transport are system boundaries; custody remains real.
        const log = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const causeCode = scenario === 'request-dispatcher-failure' ? 'UND_ERR_INVALID_ARG' : 'ECONNREFUSED';
        const cause = Object.assign(new Error(secret), { code: causeCode });
        const failure = new TypeError(secret, { cause });
        const input = { seed, serviceBinding, signal: seed.signal,
            request: { url: `${origin}/projects`, method: 'GET', redirect: 'error',
                credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose,
                    origin, method: 'GET', headerNames: ['authorization'] } } satisfies Parameters<typeof host.request>[0]['request'],
            async execute(): Promise<never> { sends++; throw failure; } };
        try {
            const pending = scenario === 'request-failure' ? host.request(input) : host.requestStream(input);
            await expect(pending).rejects.toMatchObject({ code: 'outcome_unknown', message: 'outcome_unknown', data: {
                failureCause: { phase: 'connected_account.http.execute', errorClass: 'TypeError', errorCode: causeCode, httpStatus: null },
            } });
            expect(acquisitions).toBe(1);
            expect(sends).toBe(1);
            expect(log.mock.calls).toContainEqual(['[connected-account-http-failure]', {
                phase: 'connected_account.http.execute', errorClass: 'TypeError', errorCode: causeCode, httpStatus: null,
            }]);
            expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
            expect(JSON.stringify(log.mock.calls)).not.toContain(origin);
        } finally { log.mockRestore(); }
        return;
    }
    if (scenario === 'cancelled-seed' || scenario === 'cancelled-fragment'
        || scenario === 'cancelled-stream-seed' || scenario === 'cancelled-stream-fragment') {
        const fragmentAbort = new AbortController();
        const seedCancelled = scenario === 'cancelled-seed' || scenario === 'cancelled-stream-seed';
        (seedCancelled ? invocationAbort : fragmentAbort).abort();
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
        const request = { url: `${origin}/projects`, method: 'GET', redirect: 'error',
            credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose,
                origin, method: 'GET', headerNames: ['authorization'] } } satisfies Parameters<typeof host.requestStream>[0]['request'];
        const execute = async (): Promise<never> => { sends++; throw new Error('Cancelled fragments must not send'); };
        process.on('unhandledRejection', onUnhandled);
        try {
            const input = { seed, serviceBinding, request, signal: fragmentAbort.signal, execute };
            const pending = scenario.startsWith('cancelled-stream') ? host.requestStream(input) : host.request(input);
            await expect(pending).rejects.toBeDefined();
            // Let Node perform its unhandled-rejection checkpoint; no arbitrary timer.
            await new Promise<void>(resolve => setImmediate(resolve));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(unhandled).toEqual([]);
            expect(sends).toBe(0);
            if (!seedCancelled) {
                // Observing a capture must not replace its rejection with success.
                await expect(host.request({ seed, serviceBinding, request, signal: seed.signal, execute })).rejects.toMatchObject(reportedAcquisitionFailure);
            }
        } finally { process.off('unhandledRejection', onUnhandled); }
        return;
    }
    if (scenario === 'invocation-withdrawal' || scenario === 'cloudflare-expiry') {
        const clock = scenario === 'cloudflare-expiry' ? vi.spyOn(Date, 'now').mockReturnValue(1_000) : undefined;
        const fragment = (fragmentSeed = seed) => host.request({ seed: fragmentSeed, serviceBinding, signal: fragmentSeed.signal,
            request: { url: `${origin}/projects`, method: 'GET', redirect: 'error',
                credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose, origin,
                    method: 'GET', headerNames: ['authorization'] } },
            async execute(injection) {
                sends++;
                expect(injection?.headers.authorization).toBe(`Bearer ${scenario === 'cloudflare-expiry' ? 'synthetic-cloudflare-access-token' : secret}`);
                return { status: scenario === 'cloudflare-expiry' && sends > 1 ? 401 : 200,
                    finalUrl: `${origin}/projects`, headers: {}, body: new Uint8Array() };
            },
        });
        try {
            // Real options/destroy roles can start concurrent fragments before acquisition settles.
            if (scenario === 'invocation-withdrawal') {
                await expect(Promise.all([fragment(), fragment()])).resolves.toHaveLength(2);
            } else await expect(fragment()).resolves.toMatchObject({ status: 200 });
            if (scenario === 'cloudflare-expiry') {
                clock!.mockReturnValue(3_000);
                await expect(fragment()).rejects.toMatchObject({ code: 'credential_unavailable', message: 'Sign in again, then retry.' });
                expect(sends).toBe(2);
            } else {
                available = false;
                for (const listener of invalidations) listener();
                await expect(fragment()).resolves.toMatchObject({ status: 200 });
                await expect(fragment({ ...seed, correlationId: 'next-invocation' })).rejects.toBeDefined();
                expect(sends).toBe(3);
            }
            expect(acquisitions).toBe(1);
        } finally { clock?.mockRestore(); }
        return;
    }
    if (scenario === 'stream-withdrawal' || scenario === 'stream-materialization-failure') {
        const pending = host.requestStream({ seed, serviceBinding, signal: seed.signal,
            request: { url: `${origin}/projects`, method: 'GET', redirect: 'error',
                credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose, origin, method: 'GET', headerNames: ['authorization'] } },
            async execute(injection) {
                sends++;
                expect(injection?.headers.authorization).toBe(`Bearer ${secret}`);
                return { status: 200, finalUrl: `${origin}/projects`, headers: {},
                    chunks: { async *[Symbol.asyncIterator]() {} }, async dispose() {} };
            },
        });
        if (scenario === 'stream-materialization-failure') {
            await expect(pending).rejects.toMatchObject(reportedAcquisitionFailure);
            expect(acquisitions).toBe(1);
            expect(sends).toBe(0);
            expect(invalidations.size).toBe(0);
            return;
        }
        const response = await pending;
        try {
            expect(invalidations.size).toBe(0);
            expect(acquisitions).toBe(1);
        } finally { await response.dispose(); }
        expect(invalidations.size).toBe(0);
        return;
    }
    const result = host.request({ seed, serviceBinding, signal: seed.signal,
        request: { url: `${scenario === 'origin' ? 'https://foreign.example.test' : origin}/projects`,
            method: scenario === 'method' ? 'POST' : 'GET', redirect: 'error',
            credentialBinding: { kind: 'connectedAccountPurpose', purpose: purpose.purpose, origin, method: 'GET', headerNames: ['authorization'] } },
        async execute(injection) {
            sends++;
            expect(injection?.headers.authorization).toBe(`Bearer ${secret}`);
            return { status: 200, finalUrl: `${origin}/projects`, headers: { 'x-echo': secret },
                body: new TextEncoder().encode(JSON.stringify({ echoed: secret })) };
        },
    });
    if (scenario === 'owner') {
        const response = await result;
        expect(response.status).toBe(200);
        expect(response.headers['x-echo']).toBe('[REDACTED]');
        expect(JSON.parse(new TextDecoder().decode(response.body))).toEqual({ echoed: '[REDACTED]' });
        expect(acquisitions).toBe(1); expect(sends).toBe(1);
    } else {
        await expect(result).rejects.toMatchObject({ code: 'plugin_connected_account_binding_out_of_scope' });
        expect(acquisitions).toBe(0); expect(sends).toBe(0);
    }
});

it.each(['available', 'missing'] as const)('uses the active Cursor pool key for a cloud prompt (%s)', async keyState => {
    const service = CURSOR_CLOUD_ACCOUNT_SERVICE;
    const { consumer, purpose } = CURSOR_CLOUD_SESSION_PURPOSE;
    const plugin = { id: consumer.pluginId, version: '1.0.0' };
    const contribution = { id: consumer.localId, qualifiedId: `${plugin.id}/${consumer.localId}` };
    const serviceDescriptor = cursorManifest.contributes.connectedAccountDescriptors?.find(row => row.id === service.localId);
    const materialize = cursorPortableAccountRuntime.materialize;
    if (!serviceDescriptor || !materialize) throw new Error('Expected the Cursor account contribution');
    const revision = 'csr_abcdefghijklmnopqrstuv';
    const group: QualifiedConnectedAccountGroupV4 = {
        v: 1, ref: { service, groupId: 'cursor-pool' }, incarnation: 'fixture-group', displayName: 'Cursor pool',
        activeConnectedAccountId: 'active', generation: 1, runtimeStateRevision: 0,
        policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, state: {}, createdAt: 1, updatedAt: 1,
        members: ['standby', 'active'].map((connectedAccountId, index) => ({
            v: 1, connectedAccountId, priority: index + 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1,
        })),
    };
    const profiles: QualifiedConnectedAccountProfileV4[] = ['standby', 'active'].map(accountId => ({
        ref: { service, accountId }, status: 'connected', authenticationModeId: 'api-key',
        revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true, configurationRevision: null,
        kind: 'token', expiresAt: null, displayName: accountId, scopes: [],
    }));
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected boundary call'); };
    const signal = new AbortController().signal;
    const seed = { plugin, contribution, signal, occurrenceId: 'cursor-pool-setup', correlationId: 'cursor-prompt',
        surface: 'agent' as const, isOccurrenceCurrent: () => true };
    const agentId = 'bc-00000000-0000-0000-0000-000000000001';
    const submissions: (string | null)[] = [];
    const requests: string[] = [];
    const key = 'synthetic-active-api-key';
    const adapter = createFetchPluginHttpRuntime(async (url, init) => {
        const { origin, pathname } = new URL(url);
        requests.push(pathname);
        expect(origin).toBe(CURSOR_CLOUD_ORIGIN);
        if (pathname === '/v1/environments/saved-one') return Response.json({ id: 'saved-one', name: 'Named environment' });
        if (pathname === '/v1/agents' && init?.method === 'POST') {
            submissions.push(new Headers(init.headers).get('authorization'));
            return Response.json({ agent: { id: agentId }, run: { id: 'run-one', agentId, status: 'CREATING' } });
        }
        if (pathname === `/v1/agents/${agentId}/runs/run-one/stream`) return new Response(
            'event: result\ndata: {"runId":"run-one","status":"FINISHED","text":"Reply"}\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
        );
        if (pathname === `/v1/agents/${agentId}/usage`) return Response.json({ runs: [] });
        throw new Error(`Unexpected Cursor Cloud request ${pathname}`);
    });
    const http = createStablePluginHttpHost({ adapter }).bind(seed, createPluginInvocationServiceBinding(seed.occurrenceId, 'purpose'));
    const unboundServices = createUnavailablePluginServices();
    const owner = createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [{ purpose: CURSOR_CLOUD_SESSION_PURPOSE, target: { kind: 'group', ...group.ref } }] }),
            update: unexpected, subscribe: () => ({ dispose() {} }) },
        selectTarget: unexpected,
        resolveTarget: createPurposeTargetResolver({ available: true,
            resolveService: async () => ({ service, authentication: serviceDescriptor.authentication }),
            listAccounts: async () => profiles, readGroup: async () => group,
        }),
        resolveCredentialRevision: async () => revision,
        materializeAccount: async ({ account, request, signal, credentialRevisionBasis }) => {
            credentialRevisionBasis?.captureCredentialRevision(revision);
            return materialize(request, {
                plugin, contribution: { id: service.localId, qualifiedId: `${plugin.id}/${service.localId}` },
                surface: 'cli', invokedAtMs: Date.now(), account, signal,
                configuration: { target: { kind: 'account', account, modeId: 'api-key' }, revision: 'configuration-1', values: {},
                    getSecret: async () => null },
                // The Account vault supplies raw fields. The Cursor contribution creates the header.
                credentials: { async get(field) {
                    if (field === 'credentialKind') return 'token';
                    if (field !== 'apiKey') return null;
                    if (account.accountId === 'standby') return 'synthetic-standby-key';
                    return keyState === 'available' ? key : null;
                } },
                services: unboundServices,
            }, { signal });
        },
        projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
    });
    const host = createStablePluginConnectedAccountsHost(owner);
    const connectedAccounts = host.bind(seed, [{ purpose, serviceRefs: [service], operations: ['use'], materializationKinds: ['httpHeaders'] }]);
    const agent = PluginAgentContributionV2Schema.parse(cursorManifest.contributes.agents?.find(row => row.id === consumer.localId));
    const fixture = createAcpSessionRuntimeContextFixture({ agent, pluginId: plugin.id, sessionId: 'session',
        directory: '/fixture', signal, services: { ...unboundServices, http, connectedAccounts },
        protocols: { acp: { open: unexpected, openExecutionRunConversationV1: unexpected } } });
    try {
        const runtime = createCursorAgentRuntime({ plugin, agent, signal });
        const descriptor = runtime.sessions.resolveCloudSourceDescriptor({ kind: 'environment', selection: { savedEnvironmentId: 'saved-one' } });
        if (!descriptor) throw new Error('Expected a Cursor cloud runtime descriptor');
        // A Computer supplies the daemon auth transport. Neither a healthy key nor an absent key should call it.
        const context = { ...fixture.context, session: { ...fixture.context.session, services: {
            ...fixture.context.session.services, auth: { services: { refreshRuntimeAuth: unexpected } },
        } } };
        const session = await runtime.sessions.open({ kind: 'create', sessionId: 'session', cwd: '/fixture',
            runtimeDescriptorV1: descriptor }, context);
        try {
            const result = await session.send({ inputIds: ['prompt'], input: { text: 'Prompt' }, delivery: { kind: 'newTurn', turnId: 'turn' } });
            if (keyState === 'available') {
                expect(result).toEqual({ status: 'admitted' });
                expect(submissions).toEqual([`Basic ${Buffer.from(key + ':').toString('base64')}`]);
            } else {
                expect(result).toMatchObject({ status: 'rejected', diagnostic: { code: 'credential_unavailable' } });
                expect(requests).toEqual([]);
            }
        } finally { await session.dispose(); }
    } finally {
        host.retire();
        await fixture.dispose();
    }
});
