import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { adoptHomeProfile, resetServerProfilesRuntimeForTests } from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { prepareSessionOrganizationDisplayEnvelope } from './sessionOrganizationDisplayEnvelope';

afterEach(async () => {
    resetServerProfilesRuntimeForTests();
    resetRuntimeFetch();
    await resetServerReachabilitySupervisors();
});

describe('session organization display envelope after Keep', () => {
    it('reads the Account mode from the address the person kept and never from the advertised one', async () => {
        const advertised = 'https://home.tailnet.example.ts.net:53443';
        const kept = 'http://127.0.0.1:53288';
        const identity = 'srv_kept_display_envelope';
        await adoptHomeProfile({
            descriptor: { serverUrl: advertised, canonicalServerUrl: advertised, homeServerIdentityId: identity },
            source: 'url',
            addressSelection: { serverIdentityId: identity, enteredUrl: kept, canonicalServerUrl: advertised, useCanonical: false },
        });
        const requested: string[] = [];
        setRuntimeFetch(vi.fn(async (input: RequestInfo | URL) => {
            requested.push(String(input));
            if (new URL(String(input)).pathname === '/v1/features') {
                return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: identity } },
                }));
            }
            if (new URL(String(input)).pathname === '/v1/account/encryption/currentness') return new Response(null, { status: 404 });
            return Response.json({ mode: 'plain', updatedAt: 0 });
        }));

        await expect(prepareSessionOrganizationDisplayEnvelope({
            // A plain Account on this device holds no encryption keys.
            credentials: { token: 'token-a' },
            value: { color: 'blue' },
            serverUrl: advertised,
        })).resolves.toEqual({ t: 'plain', v: { color: 'blue' } });

        expect(requested.filter((url) => url.startsWith(kept)).length).toBeGreaterThan(0);
        expect(requested.filter((url) => url.startsWith(advertised))).toEqual([]);
        expect(requested).toContain(`${kept}/v1/account/encryption`);
    });
});
