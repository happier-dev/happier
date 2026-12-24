import { describe, expect, it } from 'vitest';
import type { ServerFetch } from '@/sync/http/client';

import { KEY_SIGN_IN_UNAVAILABLE_CODE } from './authenticationFailure';
import { finalizeKeyedExternalOAuth } from './finalizeKeyedExternalOAuth';

const audience = { origin: 'https://oauth-proof.example.test', serverIdentityId: 'srv_oauth_proof' };

/** The Home answers each proof with the next scripted refusal; null accepts it. */
async function finalize(
    refusals: readonly (string | null)[],
    bootstrapping: boolean,
    home: Readonly<{ named: string | null; reported?: string }> = { named: audience.origin },
) {
    const suites: string[] = [];
    const challengeIds: string[] = [];
    let issued = 0;
    const request = (async (path: string, init?: RequestInit) => {
        if (path === '/v1/features') return Response.json({
            features: {},
            capabilities: { serverIdentity: { serverIdentityId: audience.serverIdentityId }, server: { canonicalServerUrl: home.reported } },
        });
        if (path === '/v1/auth/challenge') return Response.json({
            challengeId: `oauth-challenge-${++issued}`, nonce: 'nonce', audience: { ...audience, origin: home.named },
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        if (path !== '/v1/auth/external/github/finalize') throw new Error(`Unexpected request: ${path}`);
        const proof = JSON.parse(String(init?.body)) as { proofSuite: string; challengeId: string };
        challengeIds.push(proof.challengeId);
        const refusal = refusals[suites.push(proof.proofSuite) - 1];
        if (refusal === undefined) throw new Error(`Unexpected proof ${suites.length}`);
        return refusal === null ? Response.json({ token: 'finalized-token' }) : Response.json({ error: refusal }, { status: 400 });
    }) as ServerFetch;
    const response = await finalizeKeyedExternalOAuth({
        providerId: 'github', pending: { pending: 'pending-key' }, secret: new Uint8Array(32).fill(7),
        expectedAudience: audience, credentialKind: 'account', bootstrapping, request, ownsCustody: async () => true,
    });
    expect(new Set(challengeIds).size).toBe(suites.length);
    return { suites, status: response.status, body: await response.json() as unknown };
}

describe('finalizeKeyedExternalOAuth', () => {
    it('finishes when the Account is enrolled between the two proofs of a saved key', async () => {
        expect(await finalize(['invalid-signature', 'invalid-signature', null], false)).toEqual({
            suites: ['ml-dsa-65', 'ed25519', 'ml-dsa-65'], status: 200, body: { token: 'finalized-token' },
        });
    });

    it('finishes at a Home without an address, and sends no proof when it reports one', async () => {
        expect(await finalize([null], true, { named: null })).toMatchObject({ suites: ['ed25519'], status: 200 });
        // The request fails on any proof the script does not expect, so a sent one would name itself here.
        await expect(finalize([], true, { named: null, reported: audience.origin })).rejects.toMatchObject({ code: KEY_SIGN_IN_UNAVAILABLE_CODE });
    });

    it.each([
        { flow: 'stops after the third refused proof', refusals: ['invalid-signature', 'invalid-signature', 'invalid-signature'],
            bootstrapping: false, suites: ['ml-dsa-65', 'ed25519', 'ml-dsa-65'], error: 'invalid-signature' },
        { flow: 'stops at another refusal', refusals: ['invalid-signature', 'invalid-pending'],
            bootstrapping: false, suites: ['ml-dsa-65', 'ed25519'], error: 'invalid-pending' },
        { flow: 'sends one proof for a new key', refusals: ['invalid-signature'],
            bootstrapping: true, suites: ['ed25519'], error: 'invalid-signature' },
    ])('$flow and returns the answer readable', async ({ refusals, bootstrapping, suites, error }) => {
        expect(await finalize(refusals, bootstrapping)).toEqual({ suites, status: 400, body: { error } });
    });
});
