import { describe, expect, it } from 'vitest';
import { createStablePluginHttpHost } from './service.js';
import { createProviderRedactionLease } from './redaction.js';
import { createConnectedAccountHttpPurposeHost } from './connectedAccountPurpose.js';
import { PluginError } from '../errors.js';

describe('portable HTTP finite custody', () => {
    it.each(['request', 'requestStream'] as const)('retains an admitted safe failure cause without exposing transport content (%s)', async method => {
        const token = 'synthetic-fixture-token';
        const url = 'https://api.example.test/private-request';
        const failureCause = { phase: 'plugin.http.execute', errorClass: 'TypeError',
            errorCode: 'ECONNRESET', httpStatus: null } as const;
        const fail = async () => { throw new PluginError({ code: 'plugin_fetch_adapter_unavailable',
            message: `${url} ${token}`, details: { url, token }, failureCause }); };
        // The HTTP adapter and credential materialization are genuine external boundaries.
        const host = createStablePluginHttpHost({
            purposeHost: createConnectedAccountHttpPurposeHost({ bind: () => ({
                async materialize() { return { kind: 'httpHeaders' as const, headers: { authorization: `Bearer ${token}` } }; },
            }) }),
            adapter: { request: fail, requestStream: fail, async openWebSocket() { throw new Error('Not used'); } },
        });
        const http = host.bind({ plugin: { id: 'example.portable' }, signal: new AbortController().signal,
            isOccurrenceCurrent: () => true }, {});
        let failure: unknown;
        try { await http[method]({ url, redirect: 'error', credentialBinding: {
            kind: 'connectedAccountPurpose', purpose: 'read', origin: 'https://api.example.test',
            method: 'GET', headerNames: ['authorization'],
        } }); } catch (error) { failure = error; }
        expect(failure).toMatchObject({ code: 'plugin_fetch_adapter_unavailable',
            message: 'plugin_fetch_adapter_unavailable', data: { failureCause } });
        expect(JSON.stringify(failure)).not.toContain(token);
        expect(JSON.stringify(failure)).not.toContain(url);
    });

    it.each((['request', 'requestStream'] as const).flatMap(method =>
        [undefined, '10000', 'fixture-selected-token'].map(nativeErrorCode => ({ method, nativeErrorCode }))))(
        'preserves authored repair and excludes a registered secret in the native cause ($method, $nativeErrorCode)', async ({ method, nativeErrorCode }) => {
        const failureCause = { phase: 'plugin.http.execute', errorClass: 'Error', errorCode: 'EACCES', httpStatus: 403,
            ...(nativeErrorCode === undefined ? {} : { nativeErrorCode }) } as const;
        const details = { nativeCause: { localCause: 'native_options_changed' } };
        const fail = async () => { throw new PluginError({ code: 'credential_unavailable',
            message: 'Sign in to the selected cloud account.', remediation: { kind: 'retry' }, details, failureCause,
            diagnostics: [{ code: 'private_native_diagnostic', severity: 'error', details: { privateOutput: 'PRIVATE_DIAGNOSTIC' } }],
        }, { cause: new Error('PRIVATE_NATIVE_CAUSE') }); };
        const host = createStablePluginHttpHost({
            purposeHost: createConnectedAccountHttpPurposeHost({ bind: () => ({
                async materialize() { return { kind: 'httpHeaders' as const, headers: { authorization: 'Bearer fixture-selected-token' } }; },
            }) }),
            adapter: { request: fail, requestStream: fail, async openWebSocket() { throw new Error('Not used'); } },
        });
        const http = host.bind({ plugin: { id: 'example.portable' }, signal: new AbortController().signal,
            isOccurrenceCurrent: () => true }, {});
        let failure: unknown;
        try { await http[method]({ url: 'https://api.example.test/body', redirect: 'error', credentialBinding: {
            kind: 'connectedAccountPurpose', purpose: 'read', origin: 'https://api.example.test', method: 'GET', headerNames: ['authorization'],
        } }); } catch (error) { failure = error; }
        const { nativeErrorCode: _nativeCode, ...withoutNativeCode } = failureCause;
        expect(failure).toMatchObject({ code: 'credential_unavailable', message: 'Sign in to the selected cloud account.',
            data: { failureCause: nativeErrorCode === 'fixture-selected-token' ? withoutNativeCode : failureCause,
                details, remediation: { kind: 'retry' } } });
        expect(JSON.stringify(failure)).not.toMatch(/PRIVATE_NATIVE_CAUSE|PRIVATE_DIAGNOSTIC|fixture-selected-token/);
    });

    it('retains the native refusal code and redacts the provider message on a finite credentialed 401', async () => {
        const token = 'fixture-selected-token';
        const host = createStablePluginHttpHost({
            purposeHost: createConnectedAccountHttpPurposeHost({ bind: () => ({
                async materialize() { return { kind: 'httpHeaders', headers: { authorization: `Bearer ${token}` } }; },
            }) }),
            adapter: { async request(request) {
                return { status: 401, headers: {}, finalUrl: request.url, body: new TextEncoder().encode(JSON.stringify({
                    success: false, errors: [{ code: 8000011, message: `Git installation refused ${token}` }],
                    privateData: 'fixture-private-body',
                })) };
            }, async openWebSocket() { throw new Error('Not used'); } },
        });
        const http = host.bind({ plugin: { id: 'example.portable' }, signal: new AbortController().signal,
            isOccurrenceCurrent: () => true }, {});
        let failure: unknown;
        try { await http.request({ url: 'https://api.example.test/project', redirect: 'error', credentialBinding: {
            kind: 'connectedAccountPurpose', purpose: 'read', origin: 'https://api.example.test',
            method: 'GET', headerNames: ['authorization'],
        } }); } catch (error) { failure = error; }
        expect(failure).toMatchObject({ code: 'credential_unavailable', data: {
            details: { httpStatus: 401, providerMessage: 'Git installation refused [REDACTED]' },
            failureCause: { httpStatus: 401, nativeErrorCode: '8000011' },
        } });
        expect(JSON.stringify(failure)).not.toMatch(/fixture-selected-token|fixture-private-body/);
    });

    it.each(['request', 'requestStream'] as const)('applies a matching request interceptor without a Node operation context (%s)', async method => {
        const contribution = { id: 'headers', origins: ['https://api.example.test'] };
        const host = createStablePluginHttpHost({ adapter: {
            async request(request) { return { status: 200, headers: request.headers ?? {}, finalUrl: request.url, body: new Uint8Array() }; },
            async requestStream(request) { return { status: 200, headers: request.headers ?? {}, finalUrl: request.url,
                chunks: (async function* () {})(), async dispose() {} }; },
            async openWebSocket() { throw new Error('Not used'); },
        }, interceptorRegistry: {
            declarations: [{ pluginId: 'example.interceptor', contribution }],
            async activateContributionsOnDemand() {},
            readBindings: () => [{ pluginId: 'example.interceptor', contribution,
                async invoke(request) { return { decision: 'continue', request: { ...request, headers: { ...request.headers, 'x-intercepted': 'yes' } } }; } }],
        } });
        const http = host.bind({ plugin: { id: 'example.portable' }, signal: new AbortController().signal, isOccurrenceCurrent: () => true }, {});
        const responses = await Promise.all(['/body', '/other'].map(path =>
            http[method]({ url: `https://api.example.test${path}`, redirect: 'error' })));
        expect(responses).toMatchObject([
            { headers: { 'x-intercepted': 'yes' } },
            { headers: { 'x-intercepted': 'yes' } },
        ]);
        if (method === 'requestStream') {
            await Promise.all(responses.map(response => 'dispose' in response ? response.dispose() : undefined));
        }
    });

    it.each(['request', 'requestStream'] as const)('preserves interceptor denial without a Node operation context (%s)', async method => {
        const contribution = { id: 'deny', origins: ['https://api.example.test'] };
        const host = createStablePluginHttpHost({ adapter: {
            async request() { throw new Error('Denied request reached transport'); },
            async requestStream() { throw new Error('Denied request reached transport'); },
            async openWebSocket() { throw new Error('Not used'); },
        }, interceptorRegistry: {
            declarations: [{ pluginId: 'example.interceptor', contribution }],
            async activateContributionsOnDemand() {},
            readBindings: () => [{ pluginId: 'example.interceptor', contribution,
                async invoke() { return { decision: 'deny', code: 'blocked' }; } }],
        } });
        const http = host.bind({ plugin: { id: 'example.portable' }, signal: new AbortController().signal, isOccurrenceCurrent: () => true }, {});
        await expect(http[method]({ url: 'https://api.example.test/body', redirect: 'error' }))
            .rejects.toMatchObject({ code: 'plugin_fetch_interceptor_denied' });
    });

    it('preserves a failed transport outcome without a final purpose authority check', async () => {
        const failure = new Error('transport failed');
        const lease = createProviderRedactionLease({ values: ['selected-token'] });
        const host = createStablePluginHttpHost({ adapter: {
            async request() { throw failure; }, async requestStream() { throw failure; },
            async openWebSocket() { throw new Error('Not used'); },
        }, purposeHost: {
            request: input => input.execute(),
            requestStream: input => input.execute({ headers: { authorization: 'Bearer selected-token' },
                secretHeaderNames: ['authorization'], redact: lease.redact, createStreamingSanitizer: lease.createStreamingSanitizer }),
        } });
        try {
            const http = host.bind({ plugin: { id: 'example.portable' }, signal: new AbortController().signal, isOccurrenceCurrent: () => true }, {});
            await expect(http.requestStream({ url: 'https://api.example.test/body', redirect: 'error' })).rejects.toBe(failure);
        } finally { lease.close(); }
    });
});


// Credential materialization is the host's external secret-acquisition boundary.
describe.each(['request', 'requestStream'] as const)('pending purpose credential acquisition (%s)', method => {
    it.each(['caller', 'invocation'] as const)('settles %s cancellation before the credential boundary releases', async owner => {
        const invocation = new AbortController();
        const caller = new AbortController();
        let release = () => {};
        let entered = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        const started = new Promise<void>(resolve => { entered = resolve; });
        const host = createStablePluginHttpHost({
            purposeHost: createConnectedAccountHttpPurposeHost({ bind: () => ({
                async materialize() {
                    entered();
                    await held;
                    return { kind: 'httpHeaders' as const, headers: { authorization: 'Bearer synthetic-fixture-token' } };
                },
            }) }),
            adapter: {
                async request(request) { return { status: 200, finalUrl: request.url, headers: {}, body: new Uint8Array() }; },
                async requestStream(request) { return { status: 200, finalUrl: request.url, headers: {},
                    chunks: (async function* () {})(), async dispose() {} }; },
                async openWebSocket() { throw new Error('Not used'); },
            },
        });
        const http = host.bind({ plugin: { id: 'example.portable' }, signal: invocation.signal, isOccurrenceCurrent: () => true }, {});
        const request = { url: 'https://api.example.test/body', redirect: 'error',
            credentialBinding: { kind: 'connectedAccountPurpose', purpose: 'read', origin: 'https://api.example.test',
                method: 'GET', headerNames: ['authorization'] } } as const;
        const settled = http[method](request, { signal: caller.signal })
            .then(() => 'resolved', error => error instanceof Error ? error.name : 'unknown');
        try {
            await started;
            (owner === 'caller' ? caller : invocation).abort();
            // Give promise continuations a turn without releasing the held boundary.
            const beforeRelease = await Promise.race([settled, new Promise<string>(resolve => setImmediate(() => resolve('pending')))]);
            expect(beforeRelease).toBe('AbortError');
        } finally { release(); await settled; }
        if (owner === 'caller') {
            // Canceling one borrower leaves the invocation's shared credential capture usable.
            const response = await http[method](request);
            expect(response.status).toBe(200);
            if ('dispose' in response) await response.dispose();
        }
    });
});
