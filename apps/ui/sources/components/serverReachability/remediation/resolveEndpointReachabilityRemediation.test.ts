import { describe, expect, it } from 'vitest';

describe('resolveEndpointReachabilityRemediation', () => {
    it('does not infer a Tailscale setup problem from the address and a failed request', async () => {
        const { resolveEndpointReachabilityRemediation } = await import('./index');

        expect(await resolveEndpointReachabilityRemediation({
            endpointUrl: 'https://relay.example.ts.net',
            readiness: { status: 'server_unreachable', errorMessage: 'Network request failed' },
            isDesktopShell: false,
        })).toBeNull();
    });

    it('leaves a typed transport refusal with its producer', async () => {
        const { resolveEndpointReachabilityRemediation } = await import('./index');

        expect(await resolveEndpointReachabilityRemediation({
            endpointUrl: 'https://relay.example.ts.net',
            readiness: {
                status: 'server_unreachable',
                failure: { code: 'credential_request_redirect_refused', retryable: false, status: 307 },
            },
            isDesktopShell: true,
        })).toBeNull();
    });

    it('returns null for non-tailscale or reachable endpoints', async () => {
        const { resolveEndpointReachabilityRemediation } = await import('./index');

        expect(await resolveEndpointReachabilityRemediation({
            endpointUrl: 'https://relay.example.com',
            readiness: {
                status: 'server_unreachable',
                errorMessage: 'Network request failed',
            },
            platformOs: 'web',
            isDesktopShell: false,
        })).toBeNull();

        expect(await resolveEndpointReachabilityRemediation({
            endpointUrl: 'https://relay.example.ts.net',
            readiness: {
                status: 'auth_failed',
                errorMessage: 'Authenticated probe returned 401',
            },
            platformOs: 'web',
            isDesktopShell: false,
        })).toBeNull();
    });
});
