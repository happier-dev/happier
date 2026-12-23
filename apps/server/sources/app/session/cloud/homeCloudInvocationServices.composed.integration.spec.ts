import { expect, it, vi } from 'vitest';

import { createHomeCloudInvocationServices, type HomeCloudInvocation } from './homeCloudInvocationServices';

it('keeps vendor material masked when another refresh with the same correlation exits', async () => {
    const lifetime = new AbortController();
    const firstCanFinish = Promise.withResolvers<void>();
    const origin = 'https://cloud.example.test';
    const syntheticVendorCanary = 'fixture-vendor-key-admitted-only-on-second-refresh';
    const vendor = vi.fn<typeof fetch>(async () => Response.json({ status: 'ok' }));
    vi.stubGlobal('fetch', vendor);
    const host = createHomeCloudInvocationServices({
        plugin: { id: 'test.cloud-agent', version: '1.0.0' },
        contribution: { id: 'test', qualifiedId: 'test.cloud-agent/test' },
        occurrenceId: 'session:3',
        signal: lifetime.signal,
        logSink: { write() {} },
    });
    function invocation(accountId: string): HomeCloudInvocation {
        return {
            requester: {
                accountId, requestId: 'same-rpc-correlation', authentication: {
                    authority: 'present_user', authenticationEvidence: undefined, env: {},
                },
            },
            signal: lifetime.signal,
            async materialize(_purpose, _request, options) {
                options.registerSecret(syntheticVendorCanary);
                return { kind: 'httpHeaders', headers: { authorization: `Bearer ${syntheticVendorCanary}` } };
            },
        };
    }

    const first = host.run(invocation('first-editor'), () => firstCanFinish.promise);
    try {
        const transcript = await host.run(invocation('second-editor'), async () => {
            const response = await host.services.http.request({
                url: origin + '/run', redirect: 'error',
                credentialBinding: {
                    kind: 'connectedAccountPurpose', purpose: 'read', origin,
                    method: 'GET', headerNames: ['authorization'],
                },
            });
            expect(response.status).toBe(200);
            firstCanFinish.resolve();
            await first;
            return host.protectProviderContent(`vendor result ${syntheticVendorCanary}`);
        });
        expect(vendor).toHaveBeenCalledOnce();
        expect(transcript === 'vendor result [REDACTED]').toBe(true);
    } finally {
        firstCanFinish.resolve();
        await first;
        lifetime.abort();
        vi.unstubAllGlobals();
    }
});
