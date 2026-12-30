import { describe, expect, it } from 'vitest';

import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';

import { resolveHomeAuthenticationTarget, resolveHomeKeyChallengeExpectedAudience } from './resolveHomeAuthenticationTarget';

describe('resolveHomeAuthenticationTarget', () => {
    it('preserves descriptor identity and separates request endpoint from canonical audience', () => {
        expect(resolveHomeAuthenticationTarget({
            kind: 'descriptor',
            authority: 'account_directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_home_b',
                canonicalServerUrl: 'https://home-b.example.test',
                revision: 1,
                endpoints: [
                    { kind: 'https', url: 'http://127.0.0.1:3033' },
                    { kind: 'https', url: 'https://edge-b.example.test:8443/happier' },
                ],
            },
        })).toEqual({
            endpointUrl: 'https://edge-b.example.test:8443/happier',
            certificateTarget: {
                status: 'ready',
                applicationUrl: 'https://edge-b.example.test:8443/happier',
            },
            canonicalServerUrl: 'https://home-b.example.test',
            // A scanned or pasted descriptor vouches for its own canonical URL, so
            // first contact may be judged against it rather than the edge endpoint.
            addressAnchorUrl: 'https://home-b.example.test',
            serverId: 'srv_home_b',
            serverIdentityId: 'srv_home_b',
        });
    });

    it('withholds certificate routing when the descriptor has no valid Home identity', () => {
        expect(resolveHomeAuthenticationTarget({
            kind: 'descriptor',
            authority: 'account_directory',
            descriptor: {
                v: 1,
                homeServerIdentityId: 'home-b',
                canonicalServerUrl: 'https://home-b.example.test',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://edge-b.example.test' }],
            },
        })?.certificateTarget).toEqual({ status: 'unavailable', reason: 'no_approved_application_origin' });
    });

    it('uses the saved Home’s selected public address for authentication', async () => {
        const serverIdentityId = 'srv_auth_address';
        const canonicalServerUrl = 'http://auth-home.localhost:3033';
        const enteredUrl = 'https://auth-home.example.test';
        const profile = await adoptHomeProfile({
            descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
            source: 'url',
            addressSelection: { serverIdentityId, enteredUrl, canonicalServerUrl, useCanonical: false },
        });

        expect(resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: profile.id })).toMatchObject({
            endpointUrl: enteredUrl,
            certificateTarget: { status: 'ready', applicationUrl: enteredUrl },
            canonicalServerUrl,
            serverIdentityId,
        });
    });

    it.each(['http://192.168.1.5:3005', 'https://own-home.tail1234.ts.net'])('expects the selected address %s of a Home without a configured one', async (serverUrl) => {
        const serverIdentityId = `srv_${new URL(serverUrl).hostname.replace(/[^a-z0-9]/g, '_')}`;
        const profile = await adoptHomeProfile({ descriptor: { serverUrl, homeServerIdentityId: serverIdentityId }, source: 'manual' });
        const target = { kind: 'saved_profile', profileRef: profile.id } as const;

        expect(resolveHomeAuthenticationTarget(target)).toMatchObject({ canonicalServerUrl: serverUrl, serverIdentityId });
        expect(resolveHomeKeyChallengeExpectedAudience(target)).toEqual({ origin: serverUrl, serverIdentityId });
    });

    it('uses the saved canonical gateway when it is declared after another HTTPS endpoint', async () => {
        const canonicalServerUrl = 'https://selected.example.test:8443/happier';
        const profile = await adoptHomeProfile({
            descriptor: {
                v: 1,
                homeServerIdentityId: 'srv_selected_gateway',
                revision: 1,
                canonicalServerUrl,
                endpoints: [
                    { kind: 'https', url: 'https://other.example.test/happier' },
                    { kind: 'https', url: canonicalServerUrl },
                ],
            },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
        });

        expect(resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: profile.id })).toMatchObject({
            endpointUrl: canonicalServerUrl,
            certificateTarget: { status: 'ready', applicationUrl: canonicalServerUrl },
        });
    });

    it.each([
        { authority: 'current_connection_observation', entered: 'https://named.example.test:8443', useCanonical: false,
            endpoint: 'https://named.example.test:8443', certificate: 'https://named.example.test', requiresConfirmation: true },
        { authority: 'advisory', entered: 'https://named.example.test:8443', useCanonical: false,
            endpoint: 'https://named.example.test:8443', certificate: 'https://named.example.test:8443' },
        { authority: 'current_connection_observation', entered: 'http://127.0.0.1:3033', useCanonical: false,
            endpoint: 'http://127.0.0.1:3033', certificate: 'https://named.example.test', requiresConfirmation: true },
        { authority: 'current_connection_observation', entered: 'https://named.example.test:8443', useCanonical: true,
            endpoint: 'https://named.example.test', certificate: 'https://named.example.test' },
    ] as const)('uses the saved address $endpoint with certificate destination $certificate ($authority)', async ({
        authority, entered, useCanonical, endpoint, certificate, ...expectations
    }) => {
        const serverIdentityId = `srv_kept_unnamed_${authority}`;
        const canonicalServerUrl = 'https://named.example.test';
        const profile = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl,
                endpoints: [{ kind: 'https', url: canonicalServerUrl }] },
            source: 'url',
            descriptorAuthority: authority,
            addressSelection: { serverIdentityId, enteredUrl: entered, canonicalServerUrl, useCanonical },
        });
        expect(resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: profile.id })).toMatchObject({
            endpointUrl: endpoint,
            certificateTarget: { status: 'requiresConfirmation' in expectations ? 'confirmation_required' : 'ready', applicationUrl: certificate },
        });
    });

    it.each([
        { enteredUrl: 'https://application.example.test', status: 'ready' },
        { enteredUrl: 'https://kept-application.example.test', status: 'confirmation_required' },
    ])('resolves a separate certificate gateway from $enteredUrl as $status', async ({ enteredUrl, status }) => {
        const serverIdentityId = 'srv_saved_split_gateway';
        const canonicalServerUrl = 'https://application.example.test';
        const gateway = 'https://certificates.example.test';
        const profile = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverIdentityId, revision: 1, canonicalServerUrl,
                endpoints: [{ kind: 'https', url: gateway }] },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
            addressSelection: { serverIdentityId, enteredUrl, canonicalServerUrl, useCanonical: enteredUrl === canonicalServerUrl },
        });
        expect(resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: profile.id })).toMatchObject({
            endpointUrl: enteredUrl,
            certificateTarget: { status, applicationUrl: gateway },
        });
    });

    it('rejects URL-only targets that lack stable Home identity', () => {
        expect(resolveHomeAuthenticationTarget({ kind: 'https_url', url: 'https://unknown.example.test' })).toBeNull();
    });

});
