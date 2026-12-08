import { afterEach, describe, expect, it, vi } from 'vitest';

describe('plugins/http barrel cold-import and lazy-boundary cost contract', () => {
    afterEach(() => {
        vi.doUnmock('@happier-dev/protocol/plugins/actions/invocation');
        vi.doUnmock('@happier-dev/protocol/plugins/actions/failureAuthorPayload');
        vi.doUnmock('@happier-dev/protocol/actions/actionExecutionResult');
        vi.doUnmock('@happier-dev/protocol/connect/connected-account-purposes');
        vi.doUnmock('@happier-dev/protocol/json/strictJsonValue');
        vi.doUnmock('../../homeTarget/homeTarget.js');
        vi.resetModules();
    });

    it('imports plugins/http barrel and runs lightweight helpers with 0 heavy protocol or homeTarget loads', async () => {
        let invocationLoads = 0;
        let failureAuthorPayloadLoads = 0;
        let executionResultLoads = 0;
        let purposeSchemaLoads = 0;
        let zodStrictJsonLoads = 0;
        let homeTargetLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/plugins/actions/invocation', () => {
            invocationLoads += 1;
            throw new Error('Unexpected eager import of @happier-dev/protocol/plugins/actions/invocation');
        });
        vi.doMock('@happier-dev/protocol/plugins/actions/failureAuthorPayload', () => {
            failureAuthorPayloadLoads += 1;
            throw new Error('Unexpected eager import of @happier-dev/protocol/plugins/actions/failureAuthorPayload');
        });
        vi.doMock('@happier-dev/protocol/actions/actionExecutionResult', () => {
            executionResultLoads += 1;
            throw new Error('Unexpected eager import of @happier-dev/protocol/actions/actionExecutionResult');
        });
        vi.doMock('@happier-dev/protocol/connect/connected-account-purposes', () => {
            purposeSchemaLoads += 1;
            throw new Error('Unexpected eager import of @happier-dev/protocol/connect/connected-account-purposes');
        });
        vi.doMock('@happier-dev/protocol/json/strictJsonValue', () => {
            zodStrictJsonLoads += 1;
            throw new Error('Unexpected eager import of @happier-dev/protocol/json/strictJsonValue');
        });
        vi.doMock('../../homeTarget/homeTarget.js', () => {
            homeTargetLoads += 1;
            throw new Error('Unexpected eager import of homeTarget/homeTarget.js');
        });

        const http = await import('./index.js');

        // Zero heavy modules loaded on barrel import.
        expect(invocationLoads).toBe(0);
        expect(failureAuthorPayloadLoads).toBe(0);
        expect(executionResultLoads).toBe(0);
        expect(purposeSchemaLoads).toBe(0);
        expect(zodStrictJsonLoads).toBe(0);
        expect(homeTargetLoads).toBe(0);

        // All public barrel exports remain present.
        expect(typeof http.createProviderRedactionLease).toBe('function');
        expect(typeof http.redactPluginHttpResponse).toBe('function');
        expect(http.PROVIDER_REDACTION_REPLACEMENT).toBe('[REDACTED]');
        expect(typeof http.createPluginHttpService).toBe('function');
        expect(typeof http.createStablePluginHttpHost).toBe('function');
        expect(typeof http.createFetchPluginHttpRuntime).toBe('function');
        expect(typeof http.createConnectedAccountHttpPurposeHost).toBe('function');
        expect(typeof http.hasExactPluginHttpCredentialScope).toBe('function');
        expect(typeof http.readBoundedPluginHttpResponseBody).toBe('function');
        expect(typeof http.readDecodedFetchResponseHeaders).toBe('function');
        expect(typeof http.acceptsRecipientOperationResponseContentType).toBe('function');
        expect(typeof http.projectRecipientOperationResponseBody).toBe('function');
        expect(typeof http.readCredentialRedactionValues).toBe('function');
        expect(typeof http.snapshotPluginHttpRequest).toBe('function');
        expect(typeof http.snapshotPluginHttpStreamRequest).toBe('function');
        expect(typeof http.wrapPluginHttpStream).toBe('function');
        expect(typeof http.nextPluginHttpRedirect).toBe('function');
        expect(typeof http.toPluginHttpRedirectFailure).toBe('function');
        expect(http.MAX_PLUGIN_FETCH_REDIRECTS).toBe(10);
        expect(typeof http.isPluginHttpCredentialHeader).toBe('function');
        expect(typeof http.raceWithAbort).toBe('function');
        expect(typeof http.mergeAbortSignals).toBe('function');
        expect(http.MAX_PLUGIN_FETCH_RESPONSE_BODY_BYTES).toBe(32 * 1024 * 1024);

        // Lightweight runtime paths also require 0 heavy protocol imports.
        const lease = http.createProviderRedactionLease({ values: ['super-secret-token'] });
        expect(lease.redact('Bearer super-secret-token')).toBe('Bearer [REDACTED]');
        lease.close();

        const snap = http.snapshotPluginHttpRequest({
            url: 'https://api.example.test/v1',
            redirect: 'error',
            credentialBinding: {
                kind: 'voiceAccountOperation',
                provider: { pluginId: 'example.voice', localId: 'tts' },
                operation: 'speak',
                parameters: { voice: 'warm', speed: 1 },
            },
        });
        expect(Object.isFrozen(snap)).toBe(true);
        expect(snap.credentialBinding?.kind === 'voiceAccountOperation' && snap.credentialBinding.parameters).toEqual({ voice: 'warm', speed: 1 });

        const runtime = http.createFetchPluginHttpRuntime(async () => new Response('ok', { status: 200 }));
        const response = await runtime.request({ url: 'https://api.example.test/ok', redirect: 'error' });
        expect(response.status).toBe(200);

        const purposeHost = http.createConnectedAccountHttpPurposeHost({
            bind: () => ({ async materialize() { throw new Error('should not materialize'); } }),
        });
        const host = http.createStablePluginHttpHost({
            purposeHost,
            adapter: runtime,
        });
        const bound = host.bind({
            plugin: { id: 'example.light' },
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        }, {});
        expect((await bound.request({ url: 'https://api.example.test/plain', redirect: 'error' })).status).toBe(200);

        expect(invocationLoads).toBe(0);
        expect(failureAuthorPayloadLoads).toBe(0);
        expect(executionResultLoads).toBe(0);
        expect(purposeSchemaLoads).toBe(0);
        expect(zodStrictJsonLoads).toBe(0);
        expect(homeTargetLoads).toBe(0);
    });

    it('lazy-loads connected-account purposes and leaf failure projection without ever loading actions/invocation', async () => {
        let invocationLoads = 0;
        let failureAuthorPayloadLoads = 0;
        let executionResultLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/plugins/actions/invocation', () => {
            invocationLoads += 1;
            throw new Error('Unexpected import of @happier-dev/protocol/plugins/actions/invocation');
        });
        vi.doMock('@happier-dev/protocol/plugins/actions/failureAuthorPayload', async () => {
            failureAuthorPayloadLoads += 1;
            return await vi.importActual('@happier-dev/protocol/plugins/actions/failureAuthorPayload');
        });
        vi.doMock('@happier-dev/protocol/actions/actionExecutionResult', async () => {
            executionResultLoads += 1;
            return await vi.importActual('@happier-dev/protocol/actions/actionExecutionResult');
        });

        const [
            { createConnectedAccountHttpPurposeHost, createFetchPluginHttpRuntime, createStablePluginHttpHost },
            { CredentialRequestRedirectError },
            { PluginError },
        ] = await Promise.all([
            import('./index.js'),
            import('../../homeTarget/credentialRequestRedirectPolicy.js'),
            import('../errors.js'),
        ]);

        let materializeCalls = 0;
        const secret = 'w43a-synthetic-bearer-secret';
        const host = createStablePluginHttpHost({
            purposeHost: createConnectedAccountHttpPurposeHost({
                bind: () => ({
                    async materialize() {
                        materializeCalls += 1;
                        return { kind: 'httpHeaders' as const, headers: { authorization: `Bearer ${secret}` } };
                    },
                }),
            }),
            adapter: {
                async request(request) {
                    if (request.url.endsWith('/redirect')) {
                        throw new CredentialRequestRedirectError(302);
                    }
                    if (request.url.endsWith('/fail')) {
                        throw new PluginError({
                            code: 'upstream_failed',
                            message: `leaked ${secret}`,
                            failureCause: {
                                phase: 'plugin.http.execute',
                                errorClass: 'Error',
                                errorCode: 'ECONNRESET',
                                httpStatus: 502,
                                nativeErrorCode: secret,
                            },
                        });
                    }
                    return {
                        status: 200,
                        finalUrl: request.url,
                        headers: { 'x-echo': `Bearer ${secret}` },
                        body: new TextEncoder().encode(`body:${secret}`),
                    };
                },
                async openWebSocket() { throw new Error('unused'); },
            },
        });

        const bound = host.bind({
            plugin: { id: 'example.purpose' },
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        }, {});
        const binding = {
            kind: 'connectedAccountPurpose' as const,
            purpose: 'read',
            origin: 'https://api.example.test',
            method: 'GET' as const,
            headerNames: ['authorization'],
        };

        // Two concurrent first requests must share a single materialization capture and trigger 0 failure-module loads.
        const [r1, r2] = await Promise.all([
            bound.request({ url: 'https://api.example.test/a', redirect: 'error', credentialBinding: binding }),
            bound.request({ url: 'https://api.example.test/b', redirect: 'error', credentialBinding: binding }),
        ]);
        expect(materializeCalls).toBe(1);
        expect(new TextDecoder().decode(r1.body)).toBe('body:[REDACTED]');
        // Both the full `Bearer <secret>` header value and bare `<secret>` are registered for redaction.
        expect(r2.headers['x-echo']).toBe('[REDACTED]');
        expect(invocationLoads).toBe(0);
        expect(failureAuthorPayloadLoads).toBe(0);
        expect(executionResultLoads).toBe(0);

        // CredentialRequestRedirectError passes through purposeHost unchanged (and is translated by stable HTTP host) without loading failure modules.
        await expect(bound.request({
            url: 'https://api.example.test/redirect',
            redirect: 'error',
            credentialBinding: binding,
        })).rejects.toMatchObject({ code: 'credential_request_redirect_refused' });
        expect(invocationLoads).toBe(0);
        expect(failureAuthorPayloadLoads).toBe(0);
        expect(executionResultLoads).toBe(0);

        // Error path loads leaf failureAuthorPayload + actionExecutionResult lazily, never actions/invocation,
        // and redacts secrets BEFORE lease closes in finally.
        let caught: unknown;
        try {
            await bound.request({
                url: 'https://api.example.test/fail',
                redirect: 'error',
                credentialBinding: binding,
            });
        } catch (error) {
            caught = error;
        }
        expect(caught).toMatchObject({
            code: 'upstream_failed',
            message: 'upstream_failed',
            data: {
                failureCause: {
                    phase: 'plugin.http.execute',
                    errorClass: 'Error',
                    errorCode: 'ECONNRESET',
                    httpStatus: 502,
                },
            },
        });
        expect(JSON.stringify(caught)).not.toContain(secret);
        expect(invocationLoads).toBe(0);
        expect(failureAuthorPayloadLoads).toBe(1);
        expect(executionResultLoads).toBe(1);

        // fetchTransport transport failure lazily reuses actionExecutionResult projection without extra loads.
        const failingRuntime = createFetchPluginHttpRuntime(async () => {
            throw Object.assign(new TypeError('network down'), { code: 'ECONNRESET' });
        });
        await expect(failingRuntime.request({
            url: 'https://api.example.test/down',
            redirect: 'error',
        })).rejects.toMatchObject({
            code: 'outcome_unknown',
            data: { failureCause: { phase: 'plugin.http.execute' } },
        });
        expect(executionResultLoads).toBe(1);
    }, 15_000);
});
