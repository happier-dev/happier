import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';

import {
    getServerFeaturesSnapshot,
    probeServerFeaturesAtUrl,
    resetServerFeaturesClientForTests,
} from './serverFeaturesClient';

describe('serverFeaturesClient probeServerFeaturesAtUrl canonical cache reuse (B3)', () => {
    beforeEach(() => {
        resetServerFeaturesClientForTests();
    });

    afterEach(() => {
        resetServerFeaturesClientForTests();
        resetRuntimeFetch();
    });

    it('reuses a fresh ready canonical snapshot for the same endpointUrl instead of re-fetching /v1/features, while honoring force: true and distinct URLs', async () => {
        const homeUrl = 'https://b3-reuse.example.test';
        const { id: serverId } = await upsertAndActivateServer({ serverUrl: homeUrl });

        let publicReads = 0;
        let otherReads = 0;
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.origin === homeUrl && url.pathname === '/v1/features') {
                publicReads += 1;
                return Response.json(createRootLayoutFeaturesResponse());
            }
            if (url.origin === 'https://other-home.example.test' && url.pathname === '/v1/features') {
                otherReads += 1;
                return Response.json(createRootLayoutFeaturesResponse());
            }
            return new Response(null, { status: 404 });
        });

        // 1. Canonical snapshot populates `cache` with 1 GET /v1/features.
        const canonical = await getServerFeaturesSnapshot({ serverId });
        expect(canonical.status).toBe('ready');
        expect(publicReads).toBe(1);

        // 2. Subsequent non-forced probeServerFeaturesAtUrl for the exact same endpointUrl (with or without serverId)
        // must reuse the fresh canonical snapshot -> 0 extra GET /v1/features.
        const probedWithoutId = await probeServerFeaturesAtUrl(homeUrl);
        const probedWithId = await probeServerFeaturesAtUrl({ endpointUrl: homeUrl, serverId });
        expect(probedWithoutId.status).toBe('ready');
        expect(probedWithId.status).toBe('ready');
        expect(publicReads, 'non-forced probeServerFeaturesAtUrl must reuse fresh canonical cache').toBe(1);

        // 3. Explicit force: true must still probe live.
        const forced = await probeServerFeaturesAtUrl({ endpointUrl: homeUrl, force: true });
        expect(forced.status).toBe('ready');
        expect(publicReads, 'force: true still issues a live probe').toBe(2);

        // 4. A distinct Home URL must never reuse the active Home snapshot.
        const other = await probeServerFeaturesAtUrl('https://other-home.example.test');
        expect(other.status).toBe('ready');
        expect(otherReads).toBe(1);
    });

    it('does not reuse a canonical snapshot retained over a transient failure', async () => {
        const homeUrl = 'https://b3-transient.example.test';
        const { id: serverId } = await upsertAndActivateServer({ serverUrl: homeUrl });

        let publicReads = 0;
        let failNext = false;
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.origin === homeUrl && url.pathname === '/v1/features') {
                publicReads += 1;
                if (failNext) {
                    failNext = false;
                    return new Response(null, { status: 503 });
                }
                return Response.json(createRootLayoutFeaturesResponse());
            }
            return new Response(null, { status: 404 });
        });

        // 1. Initial ready snapshot populates canonical cache.
        const first = await getServerFeaturesSnapshot({ serverId });
        expect(first.status).toBe('ready');
        expect(publicReads).toBe(1);

        // 2. Forced refresh fails with transient 503 -> canonical cache retains previous ready value
        //    with transientRetryAtByHome set.
        failNext = true;
        const retained = await getServerFeaturesSnapshot({ serverId, force: true });
        expect(retained.status).toBe('ready');
        expect(publicReads).toBe(2);

        // 3. Non-forced probeServerFeaturesAtUrl must NOT reuse the transient-retained entry;
        //    it must probe live to observe the endpoint.
        const probed = await probeServerFeaturesAtUrl({ endpointUrl: homeUrl, serverId });
        expect(probed.status).toBe('ready');
        expect(publicReads, 'probeServerFeaturesAtUrl must not reuse a transient-retained canonical snapshot').toBe(3);
    });
});
