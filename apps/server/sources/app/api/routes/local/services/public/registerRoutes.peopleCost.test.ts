import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveEffectiveWebappBaseUrl } from '@/app/serverUrls/effectiveServerUrls';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import * as homeSettings from '@/app/home/settings/homeSettings';
import * as resourceGrantAccess from '@/app/teams/resourceGrantAccess';
import { createLocalServicePublicPeopleServer } from '@/testkit/localServicePublicPeopleServer.testkit';

/**
 * Cost shape of one admitted `people` create (OF-P-SURFACES M15 / L5): the audience is validated
 * once by the resource-grant owner and the landing origin comes from the request's single Home
 * settings read. Work does not grow with the number of principals named.
 */
describe('an admitted people share create', () => {
    let server: Awaited<ReturnType<typeof createLocalServicePublicPeopleServer>>;
    const landingLookups = vi.fn(async (request: object) => resolveEffectiveWebappBaseUrl(await readRequestHomeEnv(request)));
    beforeAll(async () => {
        vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', 'https://app.example.test');
        server = await createLocalServicePublicPeopleServer({ resolveLandingBaseUrl: landingLookups });
    }, 180_000);
    afterAll(async () => { vi.unstubAllEnvs(); await server?.close(); });

    it('validates the audience once and resolves the landing origin from one Home settings read', async () => {
        const homeReads = vi.spyOn(homeSettings, 'readHomeConfigSnapshot');
        const audienceValidations = vi.spyOn(resourceGrantAccess, 'validateResourceGrantPrincipalsInTx');
        try {
            const reply = await server.post('/v1/local-services/public', { machineId: server.preview.machineId,
                sessionId: server.preview.sessionId, previewId: server.preview.previewId, mode: 'people', audience: server.audience,
                ttlMs: 60_000, confirmation: { acknowledged: true } });
            expect(reply.status).toBe(201);
            expect(audienceValidations).toHaveBeenCalledTimes(1);
            expect(landingLookups).toHaveBeenCalledTimes(1);
            expect(homeReads).toHaveBeenCalledTimes(1);
        } finally { homeReads.mockRestore(); audienceValidations.mockRestore(); }
    });
});
