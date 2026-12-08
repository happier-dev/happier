import { describe, expect, it, vi } from 'vitest';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';

import { createActivePluginAccountAvailabilityProjectionHydrator } from './pluginAvailabilityProjection';

// This test supplies the Home transport and lifetime directly. Loading the
// process-wide socket is unnecessary and would initialize unrelated domains.
vi.mock('@/sync/api/session/apiSocket', () => ({ apiSocket: { request: vi.fn() } }));

const scope = { serverId: 'test-home', accountId: 'test-account' };
const accountPlugin = 'com.acme.account';
const machineOnlyPlugin = 'com.acme.machine-only';
const materializationsPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
const intentsPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
const cursor = 23;
const materializations = {
    availabilityCursor: cursor,
    snapshots: [{
        serverIdentityId: 'srv_identity',
        machineId: 'machine-a',
        materializations: [{
            serverIdentityId: 'srv_identity',
            machineId: 'machine-a',
            materializationId: 'installation-test',
            pluginId: machineOnlyPlugin,
            version: '1.2.3',
            sourceClass: 'localPath',
            portableRelease: false,
            uiArtifacts: [],
            enabled: true,
            trustState: 'trusted',
            observedAt: 1,
        }],
    }],
};
const intentCensus = {
    availabilityCursor: cursor,
    pluginIds: [accountPlugin],
    failedPluginIds: [],
    intentReads: [accountPlugin, machineOnlyPlugin].map(pluginId => ({
        pluginId,
        response: {
            availabilityCursor: cursor,
            hostingCapability: { enabled: false },
            intent: pluginId === machineOnlyPlugin ? null : {
                pluginId, desiredVersion: '1.2.3', enabled: true,
                offlineUiHosting: 'disabled', writableCollections: [], revision: '1',
            },
            release: null,
            uiArtifacts: [],
            packageAssets: [],
        },
    })),
};

describe('cold Plugin Account Availability census', () => {
    it.each([
        { name: 'combined census', requests: 1, bundled: true, paginated: false },
        { name: 'separate intent census', requests: 2, bundled: false, paginated: false },
        { name: 'combined census with another page', requests: 2, bundled: true, paginated: true },
    ])('loads materializations and explicit intent absence through $name', async ({ requests, bundled, paginated }) => {
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            const url = new URL(path, 'https://home.test');
            if (url.pathname === materializationsPath) {
                expect(JSON.parse(String(init?.body))).toEqual({});
                expect(new Headers(init?.headers).get('Accept'))
                    .toBe('application/vnd.happier.plugin-availability-census-v1+json');
                expect([...url.searchParams]).toEqual([['groupReportTime', '1'], ['includeIntentCensus', '1'], ['omitIntentDeclarations', '1']]);
                const firstPage = paginated ? { ...intentCensus, nextCursor: accountPlugin,
                    intentReads: intentCensus.intentReads.slice(0, 1) } : intentCensus;
                const snapshot = materializations.snapshots[0]!;
                const { serverIdentityId: _server, machineId: _machine, materializationId, observedAt, uiArtifacts, ...row }
                    = snapshot.materializations[0]!;
                return Response.json({ ...materializations, ...(bundled ? { intentCensus: firstPage } : {}),
                    snapshots: [bundled
                        ? { ...snapshot, reportObservedAt: observedAt, materializations: [[0, materializationId]] }
                        : { ...snapshot, materializations: [[0, materializationId, observedAt]] }],
                    materializationTemplates: [{ ...row, uiArtifactSet: 0 }], uiArtifactSets: [uiArtifacts],
                });
            }
            expect(path).toBe(intentsPath);
            expect(JSON.parse(String(init?.body))).toEqual({
                knownPluginIds: [machineOnlyPlugin], omitDeclarations: true, ...(paginated ? { cursor: accountPlugin } : {}),
            });
            return Response.json(paginated
                ? { ...intentCensus, pluginIds: [], intentReads: intentCensus.intentReads.slice(1) }
                : intentCensus);
        });
        const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
            captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
            getServerSnapshot: () => ({ serverId: scope.serverId, generation: 4 }),
            captureRequestAuthority: async () => ({ request }),
        });

        const result = await hydrator.refresh();
        expect(result?.snapshot.materializations.map(row => row.pluginId)).toEqual([machineOnlyPlugin]);
        expect(result?.failedPluginIds).toEqual([]);
        expect(result?.snapshot.intentReads.map(({ pluginId, response }) => [pluginId, response.intent?.pluginId ?? null]))
            .toEqual([[accountPlugin, accountPlugin], [machineOnlyPlugin, null]]);
        expect(request).toHaveBeenCalledTimes(requests);
    });
});
