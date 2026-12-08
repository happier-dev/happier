// Load the Account fixture before modules that depend on its platform boundaries.
import { domainHttp, jsonResponse, prepareAccountChangeWakeSchedulingHarness, syncRuntime, AVAILABILITY_PLUGIN_ID, availabilityMaterializationsResponse, availabilityIntentDiscoveryResponse } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import type { InvalidateSync } from '@/utils/sessions/sync';

describe('sync AccountChange catch-up projection · Artifact Availability', () => {
    it.each(['materializations', 'intent_census', 'request', 'transport'] as const)('settles a mounted Artifact when initial Availability cannot publish (%s), then recovers on new facts', async phase => {
        await prepareAccountChangeWakeSchedulingHarness();
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('./domains/plugins/availability/projection');
        const { acquirePluginSelectedArtifactLease } = await import('./domains/plugins/availability/artifactLease');
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        clearPluginAccountAvailabilityProjection();
        const reader = readPluginAccountAvailability(lifetime.scope);
        const controller = new AbortController();
        const fetchBytes = vi.fn(async () => new Map<string, Uint8Array>());
        let settled: Awaited<ReturnType<typeof acquirePluginSelectedArtifactLease>> | undefined;
        const pending = acquirePluginSelectedArtifactLease({ reader, accountLifetime: lifetime,
            signal: controller.signal, slot: { pluginId: AVAILABILITY_PLUGIN_ID,
                contributionId: 'page', tier: 'hostedWeb', platform: 'web' },
            // Selection precedes graph/byte admission. No graph is fabricated
            // to make a failed Account refresh look like an executable release.
            artifactGraph: null, sources: [{ kind: 'daemon', fetch: fetchBytes }],
        }).then(result => { settled = result; return result; });
        const queue = (syncRuntime! as unknown as { pluginAvailabilitySync: InvalidateSync }).pluginAvailabilitySync;
        let malformed = true;
        const failureCode = phase === 'request' || phase === 'transport' ? 'plugin_availability_unavailable' : 'plugin_availability_invalid_response';
        domainHttp.mockImplementation(async ({ url }) => {
            const path = new URL(url).pathname;
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
                if (malformed && phase === 'transport') throw new TypeError('Network request failed');
                if (malformed && phase === 'request') return Response.json({}, { status: 503 });
                return malformed && phase === 'materializations'
                    ? jsonResponse({ availabilityCursor: 'invalid', snapshots: [] }) : availabilityMaterializationsResponse();
            }
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) return malformed && phase === 'intent_census'
                ? jsonResponse({ availabilityCursor: 9, intentReads: 'invalid', pluginIds: [], failedPluginIds: [] })
                : availabilityIntentDiscoveryResponse();
            return Response.json({}, { status: 404 });
        });
        try {
            // Observe an actual failed attempt, not an HTTP read that is
            // intentionally still pending under its existing recovery policy.
            await expect(syncRuntime!.ensurePluginAccountAvailability()).rejects.toBeInstanceOf(Error);
            await vi.waitFor(() => expect(settled).toEqual({ kind: 'unavailable', code: failureCode }));
            expect(reader.readCurrentAccountExecution(AVAILABILITY_PLUGIN_ID)).toMatchObject({
                kind: 'unavailable', code: failureCode,
            });
            expect(fetchBytes).not.toHaveBeenCalled();
            malformed = false;
            await syncRuntime!.ensurePluginAccountAvailability();
            expect(reader.readMaterializations()).toMatchObject({ kind: 'available', availabilityCursor: 9 });
            expect(reader.readCurrentAccountExecution(AVAILABILITY_PLUGIN_ID)).not.toMatchObject({ code: failureCode });
            // A failed refresh is not a withdrawal of already confirmed facts.
            malformed = true;
            await expect(syncRuntime!.refreshPluginAccountAvailability()).rejects.toBeInstanceOf(Error);
            expect(reader.readMaterializations()).toMatchObject({ kind: 'available', availabilityCursor: 9 });
            expect(reader.readCurrentAccountExecution(AVAILABILITY_PLUGIN_ID)).not.toMatchObject({ code: failureCode });
            expect(fetchBytes).not.toHaveBeenCalled();
        } finally {
            controller.abort();
            await pending;
            queue.stop();
        }
    });
});
