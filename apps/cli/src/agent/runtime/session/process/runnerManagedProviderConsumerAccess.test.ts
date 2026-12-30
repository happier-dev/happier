import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';

import { describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { z } from 'zod';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ProviderRuntimeBindingBasisV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';

import { createRunnerManagedProviderConsumerAccess, createRunnerManagedProviderHttpBindingRequest, createRunnerManagedProviderRunSourceOpener } from './runnerManagedProviderConsumerAccess';
import { startProviderBrokerApplicationServer } from '@/providers/broker/providerBrokerApplicationServer';
import { startManagedProviderConsumerApplication } from '@/providers/broker/managedProviderConsumerApplication';
import { createStableRunnerPluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnixAgentIdentityLaunch } from '@/daemon/agentIsolation/unixAgentIdentityAdapter';
import { createSessionBrokerApplicationEvidence } from '@/providers/broker/sessionBrokerApplicationEvidence';
import { createSessionTurnLifecycle } from '../turn/lifecycle';

describe('runner shared Provider consumer access', () => {
    it.each([
        {
            owner: 'runner access',
            phase: 'plugin_services.managed_provider.runner_consumer_access.credential_transport',
            start: () => createRunnerManagedProviderConsumerAccess({
                signal: new AbortController().signal,
                credentialTransport: { id: 'key', protocols: ['anthropic'], uses: ['runtime'],
                    destination: { kind: 'queryParam', name: 'key', format: 'raw' } },
                readAccess: vi.fn(async () => ({ endpointUrl: 'http://127.0.0.1:1/v1', headers: {} })),
                materialize: vi.fn(async () => null),
            }),
        },
        {
            owner: 'consumer application',
            phase: 'plugin_services.managed_provider.consumer_application.credential_transport',
            start: () => startManagedProviderConsumerApplication({
                signal: new AbortController().signal,
                endpointUrl: 'http://127.0.0.1:1/v1',
                credentialTransport: { destination: { kind: 'queryParam', name: 'key', format: 'raw' } },
                request: vi.fn(async () => ({ ok: false as const, reasonCode: 'broker_unavailable' as const })),
            }),
        },
    ])('publishes the exact $owner transport refusal before effects', async ({ start, phase }) => {
        await expect(start()).rejects.toMatchObject({
            code: 'plugin_services_managed_provider_authority_unavailable',
            data: { failureCause: {
                phase,
                errorCode: 'plugin_services_managed_provider_authority_unavailable',
            } },
        });
    });

    it.each([
        { reasonCode: 'request_too_large', status: 413 },
        { reasonCode: 'team_credential_usage_limit', status: 403,
            usageLimit: { metric: 'total_tokens', remaining: '0', resetsAtUtc: '2026-09-15T00:00:00.000Z' } },
    ] as const)('preserves $reasonCode through the ExecutionRun source and consumer HTTP hop', async refusal => {
        const failure = { ok: false as const, reasonCode: refusal.reasonCode,
            ...('usageLimit' in refusal ? { usageLimit: refusal.usageLimit } : {}) };
        let receivedRequests = 0;
        const daemon = await startProviderBrokerApplicationServer({ handler: async () => failure,
            localConsumer: { authorize: () => true, request: async () => { receivedRequests++; return failure; } } });
        const signal = new AbortController().signal;
        const transport = { id: 'bearer', protocols: ['anthropic'], uses: ['runtime'],
            destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
        const basis = ProviderRuntimeBindingBasisV1Schema.parse({
            v: 1, agentTargetKey: 'agent:happier.agent.claude/claude', connectionId: 'run-connection',
            contributionKey: 'acme.providers/gateway',
            deployment: { kind: 'managedLocal', gatewayPlacement: { kind: 'sessionMachine' },
                implementationIdentity: { pluginId: 'acme.providers', localId: 'gateway' },
                managedRuntime: { kind: 'managed', dependencies: [], endpointTemplateIds: ['messages'], connectedAccounts: [], requestAuthUses: [] },
                purposeBindings: { v: 1, bindings: [] } },
            endpoint: { endpointTemplateId: 'messages', protocol: 'anthropic', publicHeaders: {} },
            runtimeCredentialTransport: transport, prepared: { v: 1, materialization: 'spawnEnv' }, adapterVersion: 1,
            credentialAuthorization: { connectionSecurityFingerprint: 'a'.repeat(64), grantFingerprint: 'b'.repeat(64) },
            agentSupport: { acceptsProtocols: ['anthropic'], required: { streaming: true },
                credentialSupport: { supportsNoAuth: true, apiKeyTransports: [] },
                authIsolation: { suppressConnectedServiceIds: [], ownedEnvKeys: [] },
                materialization: 'spawnEnv', applyPolicy: 'restart_session', supportsFreeformModelIds: true },
        });
        // Authenticated daemon RPC is the boundary; both HTTP applications and
        // the Run source/consumer adapters beneath it remain real.
        const binding = { kind: 'provider_managed.binding' as const, bindingId: 'run-binding',
            endpointUrl: `${daemon.localConsumerEndpointUrl}/v1`, headers: {} };
        const readBinding = vi.fn(async () => binding);
        const open = createRunnerManagedProviderRunSourceOpener({ isOwnerCurrent: async () => true,
            services: { openBinding: async () => binding, readBinding,
                closeBinding: async () => {}, resolvePurpose: async () => { throw new Error('Not used by binding access'); } } });
        let cleanup: (() => Promise<void>) | undefined;
        let replacement: Awaited<ReturnType<typeof startProviderBrokerApplicationServer>> | undefined;
        try {
            const opened = await open({ accountId: 'account-1', runtimeBindingBasis: basis,
                agentId: 'happier.agent.claude/claude', modelId: 'example', targetMachineId: 'machine-1',
                expectedAccountSettingsScopeKey: 'account-scope', readAccountSettingsSnapshot: async () => null,
                resolveManagedPurposeBindingIntent: async () => { throw new Error('Not used by binding access'); },
                signal, isCurrent: () => true,
                request: { source: { kind: 'account_connection', connectionId: basis.connectionId,
                    expectedConnectionSecurityFingerprint: 'a'.repeat(64), expectedManagedRuntimeBindingFingerprint: 'c'.repeat(64) },
                    application: { agentTargetKey: basis.agentTargetKey, implementationIdentity: { pluginId: 'acme.providers', localId: 'gateway' },
                        endpointTemplateId: 'messages', protocol: 'anthropic' },
                    consumer: { kind: 'execution_run', executionRunId: 'run-1' }, executionRunOccurrenceId: 'occurrence-1', consumerMachineId: 'machine-1' },
            });
            if (!opened) throw new Error('Expected admitted Run source');
            cleanup = opened.cleanup;
            const consumer = await startManagedProviderConsumerApplication({ signal, endpointUrl: binding.endpointUrl,
                credentialTransport: transport,
                request: async request => await opened.revalidate(request.signal)
                    ? { ok: true, response: await opened.access.request(request) }
                    : { ok: false, reasonCode: 'resource_forbidden' } });
            cleanup = async () => { await consumer.cleanup(); await opened.cleanup(); };
            const send = () => fetch(`${consumer.endpointUrl}/messages`, { headers: { authorization: consumer.renderedCredential } });
            const response = await send();
            expect(response.status).toBe(refusal.status);
            expect(response.headers.get('x-happier-provider-broker-error-code')).toBe(refusal.reasonCode);
            expect(await response.json()).toMatchObject({ error: { code: refusal.reasonCode,
                ...('usageLimit' in refusal ? { usageLimit: refusal.usageLimit } : {}) } });
            expect(readBinding.mock.calls).toHaveLength(0);
            expect(receivedRequests).toBe(1);

            if (refusal.reasonCode === 'request_too_large') {
                replacement = await startProviderBrokerApplicationServer({ handler: async () => failure,
                    localConsumer: { authorize: () => true, request: async () => { receivedRequests++; return failure; } } });
                readBinding.mockResolvedValueOnce({ ...binding, bindingId: 'replacement-binding',
                    endpointUrl: `${replacement.localConsumerEndpointUrl}/v1` });
                await daemon.close();
                const interrupted = await send();
                expect(interrupted.status).toBe(503);
                await interrupted.text();
                expect(readBinding.mock.calls).toHaveLength(0);
                expect(receivedRequests).toBe(1);

                const next = await send();
                expect(next.status).toBe(refusal.status);
                await next.text();
                expect(readBinding.mock.calls).toHaveLength(1);
                expect(receivedRequests).toBe(2);
            }
        } finally { await cleanup?.(); await replacement?.close(); await daemon.close(); }
    });

    it('preserves a real daemon refusal through the runner application hop and in turn evidence', async () => {
        const failureCause = projectActionFailureCauseV1(
            Object.assign(new Error('private-daemon-address'), { code: 'ECONNREFUSED' }), 'providers.runtime_start');
        const refusal = { ok: false, reasonCode: 'broker_unavailable', failureCause } as const;
        const daemon = await startProviderBrokerApplicationServer({
            handler: async () => refusal,
            localConsumer: { authorize: () => true, request: async () => refusal },
        });
        const evidence = createSessionBrokerApplicationEvidence({ sessionId: 'session-1', pid: process.pid,
            readActiveTurnId: () => 'turn-1', isCurrent: () => true });
        const consumer = await createRunnerManagedProviderConsumerAccess({
            signal: new AbortController().signal,
            beginRequest: evidence.beginManagedGatewayRequest,
            credentialTransport: { id: 'bearer', protocols: ['anthropic'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
            readAccess: async () => ({ endpointUrl: `${daemon.localConsumerEndpointUrl}/v1`, headers: {} }),
            materialize: async ({ endpointUrl, credentialPlaceholder }) => ({ v: 1, kind: 'spawnEnv', env: [
                { name: 'URL', value: endpointUrl, source: 'provider' },
                { name: 'TOKEN', value: credentialPlaceholder, source: 'provider' },
            ] }),
        });
        try {
            const environment = consumer.transformLaunchEnvironment(Object.fromEntries(
                consumer.materialization.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]])));
            const response = await fetch(`${environment.URL}/messages`, {
                headers: { authorization: `Bearer ${environment.TOKEN}` },
            });
            expect(response.status).toBe(503);
            expect(response.headers.get('x-happier-provider-broker-error-code')).toBe('broker_unavailable');
            const body: unknown = await response.json();
            expect.soft(body).toMatchObject({ error: { code: 'broker_unavailable', failureCause } });
            expect(JSON.stringify(body)).not.toContain('private-daemon-address');
            expect(await evidence.readFailureEvidence('turn-1')).toMatchObject({
                managedGatewayFailure: { code: 'broker_unavailable', actionCause: failureCause },
            });
        } finally { await consumer.cleanup(); await daemon.close(); }
    });

    it.each([
        ['session_not_active', 'session_not_active', 403],
        ['operation_not_current', 'operation_not_current', 403],
        ['managed_provider_authorization_changed', 'resource_unavailable', 403],
        ['plugin_services_managed_provider_authority_unavailable', 'resource_unavailable', 403],
        ['managed_provider_runtime_unavailable', 'resource_unavailable', 403],
        ['broker_unavailable', 'broker_unavailable', 503],
        ['private-reason-do-not-log', 'broker_unavailable', 503],
    ] as const)('returns the closed Home refusal %s after a fresh read without forwarding another request', async (causeCode, expectedCode, expectedStatus) => {
        let refused = false;
        let accessReads = 0;
        const consumer = await createRunnerManagedProviderConsumerAccess({
            signal: new AbortController().signal,
            credentialTransport: { id: 'bearer', protocols: ['anthropic'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
            // Authenticated daemon RPC boundary, including its existing typed cause.
            readAccess: async () => {
                accessReads++;
                if (refused) throw new PluginError({ code: causeCode === 'managed_provider_runtime_unavailable'
                    || causeCode === 'managed_provider_authorization_changed'
                    ? causeCode : 'broker_unavailable',
                    message: 'private-error-do-not-log', details: { cause: { code: causeCode, stage: 'dispatch' } },
                    ...(causeCode === 'managed_provider_authorization_changed' ? {
                        retryable: false, failureCause: { phase: 'providers.runtime_start', errorClass: 'Error',
                            errorCode: 'resource_unavailable', httpStatus: null },
                    } : {}) });
                return { endpointUrl: 'http://127.0.0.1:1/v1', headers: { authorization: 'Bearer private-daemon-token' } };
            },
            materialize: async ({ endpointUrl, credentialPlaceholder }) => ({ v: 1, kind: 'spawnEnv', env: [
                { name: 'URL', value: endpointUrl, source: 'provider' },
                { name: 'TOKEN', value: credentialPlaceholder, source: 'provider' },
            ] }),
        });
        try {
            const environment = consumer.transformLaunchEnvironment(Object.fromEntries(
                consumer.materialization.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]])));
            refused = true;
            const response = await fetch(`${environment.URL}/messages`, { method: 'POST',
                headers: { authorization: `Bearer ${environment.TOKEN}` }, body: '{}' });
            expect(response.status).toBe(expectedStatus);
            const body = z.looseObject({ error: z.looseObject({ failureCause: z.optional(z.unknown()) }) }).parse(await response.json());
            expect(body).toMatchObject({ error: { code: expectedCode } });
            if (causeCode === 'managed_provider_authorization_changed') {
                expect(body.error.failureCause).toMatchObject({ phase: 'providers.runtime_start', errorCode: expectedCode });
            }
            if (causeCode === 'managed_provider_runtime_unavailable' || causeCode === 'plugin_services_managed_provider_authority_unavailable') {
                expect(body.error.failureCause).toMatchObject({ errorCode: causeCode });
            }
            expect(JSON.stringify(body)).not.toContain('private-');
            expect(accessReads).toBe(2); // Initial binding plus one read for the refused request.
        } finally { await consumer.cleanup(); }
    });
    it.each([
        ['a spent key', 403, { error: { code: 403, message: 'Key limit exceeded', metadata: {
            scope: 'key_limit', limit_source: 'openrouter_key_limit', resets_at: '2026-10-12T00:00:00.000Z' } } },
            { source: 'usage_limit', usageLimit: { limitCategory: 'usage_limit', resetAtMs: Date.UTC(2026, 9, 12) } }],
        ['spent credits in the Messages format', 402, { type: 'error', error: { type: 'billing_error', message: 'Insufficient credits' } },
            { source: 'usage_limit', usageLimit: { limitCategory: 'usage_limit' } }],
        ['a refused permission', 403, { error: { code: 403, message: 'Forbidden' } }, { source: 'auth_error' }],
    ] as const)('tells the person about %s behind the gateway, whatever the Agent reports', async (_name, status, body, expected) => {
        const text = JSON.stringify(body);
        const gateway = createServer((_request, response) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(text); });
        await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
        const address = gateway.address();
        if (!address || typeof address === 'string') throw new Error('Expected a gateway port');
        const evidence = createSessionBrokerApplicationEvidence({ sessionId: 'session-1', pid: process.pid,
            readActiveTurnId: () => 'turn-1', isCurrent: () => true });
        const consumer = await createRunnerManagedProviderConsumerAccess({
            signal: new AbortController().signal,
            credentialTransport: { id: 'bearer', protocols: ['anthropic'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
            beginRequest: evidence.beginManagedGatewayRequest,
            readAccess: async () => ({ endpointUrl: `http://127.0.0.1:${address.port}/v1`, headers: {} }),
            materialize: async ({ endpointUrl, credentialPlaceholder }) => ({ v: 1, kind: 'spawnEnv', env: [
                { name: 'URL', value: endpointUrl, source: 'provider' },
                { name: 'TOKEN', value: credentialPlaceholder, source: 'provider' },
            ] }),
        });
        try {
            const environment = consumer.transformLaunchEnvironment(Object.fromEntries(
                consumer.materialization.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]])));
            const response = await fetch(`${environment.URL}/messages`, { method: 'POST',
                headers: { authorization: `Bearer ${environment.TOKEN}` }, body: '{}' });
            expect([response.status, await response.text()]).toEqual([status, text]);

            const issues: unknown[] = [];
            const lifecycle = createSessionTurnLifecycle({
                session: { sessionId: 'session-1', enqueueSessionTurnMutation: async mutation => {
                    if (mutation.action === 'fail') issues.push(mutation.issue);
                } },
                readTeamCredentialFailureEvidence: turnId => evidence.readFailureEvidence(turnId),
            });
            const turn = { sessionId: 'session-1', turnId: 'turn-1' };
            lifecycle.observeRuntimeEvent({ ...turn, kind: 'turn-start', sequence: 1, emittedAtMs: 1, startedBy: 'host' });
            lifecycle.observeRuntimeEvent({ ...turn, kind: 'turn-failed', sequence: 2, emittedAtMs: 2, diagnostic: {
                code: 'provider.auth', severity: 'error', message: 'Authentication failed', details: { v: 1, source: 'auth_error' } } });
            await lifecycle.drainAcceptedLifecycle();
            expect(issues).toEqual([expect.objectContaining({ source: expected.source,
                ...('usageLimit' in expected ? { sanitizedPreview: 'Usage limit reached', usageLimit: expect.objectContaining(expected.usageLimit) } : {}) })]);
            lifecycle.dispose();
        } finally { await consumer.cleanup(); gateway.close(); }
    });

    it.each(['header', 'keyless'] as const)('isolates %s consumer access and cancellation on a shared gateway', async (transport) => {
        const streams: ServerResponse[] = [];
        const requests: Array<{ headers: IncomingHttpHeaders; url: string | undefined }> = [];
        const upstream = createServer((request, response) => {
            requests.push({ headers: request.headers, url: request.url });
            response.writeHead(200, { 'content-type': 'text/plain' });
            streams.push(response);
            response.write('started');
        });
        await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
        const address = upstream.address();
        if (!address || typeof address === 'string') throw new Error('Expected loopback gateway');
        const lifetime = new AbortController();
        const createConsumer = () => createRunnerManagedProviderConsumerAccess({
            signal: lifetime.signal,
            credentialTransport: transport === 'keyless' ? null : {
                id: 'bearer', protocols: ['anthropic'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
            },
            // Supply the private daemon RPC response. The consumer relay and stream lifetime are real.
            readAccess: async () => {
                const headers: Record<string, string> = transport === 'keyless' ? {} : { authorization: 'Bearer daemon-consumer' };
                return { endpointUrl: `http://127.0.0.1:${address.port}/v1`, headers };
            },
            materialize: async ({ endpointUrl, credentialPlaceholder }) => ({ v: 1, kind: 'spawnEnv', env: [
                { name: 'URL', value: endpointUrl, source: 'provider' },
                { name: 'TOKEN', value: credentialPlaceholder, source: 'provider' },
            ] }),
        });
        const consumers = await Promise.all([createConsumer(), createConsumer()]);
        const firstRequest = new AbortController();
        const environments = consumers.map(consumer => {
            const publicEnvironment = Object.fromEntries(consumer.materialization.env.flatMap((entry) => entry.value === null ? [] : [[entry.name, entry.value]]));
            return consumer.transformLaunchEnvironment(publicEnvironment);
        });
        const open = async (index: number, signal?: typeof firstRequest.signal) => {
            const environment = environments[index]!;
            const response = await fetch(`${environment.URL}/messages`, { headers: {
                ...(environment.TOKEN ? { authorization: `Bearer ${environment.TOKEN}` } : {}),
                'x-api-key': 'caller-other-credential', 'x-happier-machine-local-capability': 'caller-transport-capability' }, ...(signal ? { signal } : {}) });
            const reader = response.body!.getReader();
            expect(new TextDecoder().decode((await reader.read()).value)).toBe('started');
            return reader;
        };
        try {
            const urls = environments.map(environment => new URL(environment.URL!));
            expect(urls.map(url => [url.hostname, url.pathname])).toEqual([['127.0.0.1', '/v1'], ['127.0.0.1', '/v1']]);
            expect(urls[0]!.port).not.toBe(urls[1]!.port);
            if (transport === 'keyless') expect(environments.every(environment => environment.TOKEN === undefined)).toBe(true);
            const first = await open(0, firstRequest.signal);
            const second = await open(1);
            for (const { headers, url } of requests) {
                expect(url).toBe('/v1/messages');
                expect(headers.authorization).toBe(transport === 'keyless' ? undefined : 'Bearer daemon-consumer');
                expect(headers['x-api-key']).toBeUndefined();
                expect(headers['x-happier-machine-local-capability']).toBeUndefined();
            }
            firstRequest.abort();
            await vi.waitFor(() => expect(streams[0]?.destroyed).toBe(true));
            expect(streams[1]?.destroyed).toBe(false);
            await consumers[0]!.cleanup();
            streams[1]!.write('still-alive');
            expect(new TextDecoder().decode((await second.read()).value)).toBe('still-alive');
            streams[1]!.end();
            expect((await second.read()).done).toBe(true);
            await first.cancel().catch(() => undefined);
            await second.cancel();
        } finally {
            lifetime.abort();
            await Promise.all(consumers.map((consumer) => consumer.cleanup()));
            for (const response of streams) response.destroy();
            await new Promise<void>((resolve, reject) => upstream.close((error) => error ? reject(error) : resolve()));
        }
    });

    it.each<{ headers: Record<string, string>; text: string }>([
        { headers: { authorization: 'Bearer daemon-consumer' }, text: 'Managed Provider request ended before the child responded' },
        { headers: {}, text: 'Managed Provider request lost its connection to the child' },
    ])('preserves the typed loss of an interrupted managed response ($text)', async ({ headers, text }) => {
        let reply: ServerResponse | undefined;
        const upstream = createServer((_request, response) => {
            reply = response;
            response.write('started');
        });
        await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
        const address = upstream.address();
        if (!address || typeof address === 'string') throw new Error('Expected loopback gateway');
        const request = createRunnerManagedProviderHttpBindingRequest(
            async () => ({ endpointUrl: `http://127.0.0.1:${address.port}/v1`, headers }),
            headers.authorization ? async () => true : undefined,
        );
        try {
            const result = await request({ method: 'POST', pathAndQuery: '/v1/messages' });
            if (!result.ok || !result.response.body) throw new Error('Expected a managed response stream');
            const reader = result.response.body.getReader();
            expect(new TextDecoder().decode((await reader.read()).value)).toBe('started');
            reply?.destroy();
            await expect(reader.read()).rejects.toMatchObject({ code: 'plugin_managed_server_connection_lost', message: text });
        } finally {
            reply?.destroy();
            await new Promise<void>(resolve => upstream.close(() => resolve()));
        }
    });

    it('admits an isolated RunAs Agent launch to the consumer application with the runner credential', async () => {
        // Composed path behind the 2026-11-22 guest 403: shared gateway access, the runner
        // transform, the RunAs launch frame and the exec owner are real. Only sudo is
        // substituted: the launched child reads the frame the way the agent-launch shim does.
        const daemon = await startProviderBrokerApplicationServer({
            handler: async () => ({ ok: false, reasonCode: 'broker_unavailable' }),
            localConsumer: { authorize: () => true, request: async () => ({ ok: false, reasonCode: 'broker_unavailable' }) },
        });
        const consumer = await createRunnerManagedProviderConsumerAccess({
            signal: new AbortController().signal,
            credentialTransport: { id: 'bearer', protocols: ['anthropic'], uses: ['runtime'], destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } },
            readAccess: async () => ({ endpointUrl: `${daemon.localConsumerEndpointUrl}/v1`, headers: {} }),
            materialize: async ({ endpointUrl, credentialPlaceholder }) => ({ v: 1, kind: 'spawnEnv', env: [
                { name: 'URL', value: endpointUrl, source: 'provider' },
                { name: 'TOKEN', value: credentialPlaceholder, source: 'provider' },
            ] }),
        });
        const agentEnvironment = Object.fromEntries(
            consumer.materialization.env.flatMap(entry => entry.value === null ? [] : [[entry.name, entry.value]]));
        const runAs = createUnixAgentIdentityLaunch({
            managedHappierBinaryPath: process.execPath, executable: '/usr/bin/claude', args: [], cwd: '/tmp',
            runtimeHome: '/tmp/member-home', environment: agentEnvironment,
            selectedEnvironmentKeys: ['URL', 'TOKEN'], selectedMaterials: [],
        });
        const child = [
            'let frame = Buffer.alloc(0);',
            'process.stdin.on("data", async (chunk) => {',
            ' frame = Buffer.concat([frame, chunk]);',
            ' if (frame.length < 12 || frame.length < 12 + frame.readUInt32BE(8)) return;',
            ' const { environment } = JSON.parse(frame.subarray(12, 12 + frame.readUInt32BE(8)).toString("utf8"));',
            ' const response = await fetch(environment.URL + "/messages", { method: "POST", body: "{}",',
            '  headers: { authorization: "Bearer " + environment.TOKEN } });',
            ' process.exit(response.status === 503',
            '  && response.headers.get("x-happier-provider-broker-error-code") === "broker_unavailable" ? 0 : response.status === 403 ? 13 : 1);',
            '});',
        ].join('');
        const service = createStableRunnerPluginExecService({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            agentCli: { async checkReadiness(request) { return { launchable: request.candidates.map((agentId) => ({ agentId })) }; } },
            resolveExecutable: async () => { throw new Error('No host executable resolution expected'); },
            async resolveSystemTool(request) {
                return { resolutionId: 'resolution-isolated-agent', launch: { command: process.execPath, args: [], env: {} },
                    result: { executable: { kind: 'systemTool', id: request.toolId }, executablePath: process.execPath } };
            },
            transformAgentChildLaunchEnvironment: consumer.transformLaunchEnvironment,
            async authorizeLaunch() {
                return Object.freeze({ command: process.execPath, args: Object.freeze(['-e', child]), env: Object.freeze({ ...runAs.env }),
                    stdinPreamble: new Uint8Array(runAs.stdinPreamble), release() {} });
            },
        });
        try {
            const launched = await service.spawn({ executable: { kind: 'systemTool', id: 'fixture.node' } });
            await expect(launched.wait()).resolves.toMatchObject({ termination: { observed: { kind: 'exit', exitCode: 0 } } });
        } finally { await consumer.cleanup(); await daemon.close(); }
    });
});
