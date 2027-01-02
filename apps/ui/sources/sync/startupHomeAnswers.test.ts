import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { SESSION_ORGANIZATION_SNAPSHOT_VERSION } from '@happier-dev/protocol/sessions/organization/constants';
import { describe, expect, it } from 'vitest';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { readAcpCatalogRow } from '@/sync/api/account/apiAcpCatalog';
import { readConnectedAccountCatalogRowInContext, withConnectedAccountCatalogAccount } from '@/sync/api/account/apiConnectedAccountCatalog';
import { fetchMcpServerCatalogRowV1 } from '@/sync/api/account/apiMcpServerCatalog';
import { readNotificationChannelCatalogRowInContext } from '@/sync/api/account/apiNotificationChannelCatalog';
import { readServerFeaturesResponse } from '@/sync/api/capabilities/serverFeaturesParse';
import { readMachineCensus } from '@/sync/api/machines/machineRowsApi';
import { createActivePluginAccountAvailabilityProjectionHydrator } from '@/sync/api/plugins/availability/pluginAvailabilityProjection';
import { fetchChanges, fetchCurrentChangesCursor } from '@/sync/api/session/apiChanges';
import { fetchSessionOrganizationSnapshot } from '@/sync/api/session/sessionOrganizationApi';
import { readAccountProfileForAdmission } from '@/sync/engine/account/syncAccount';
import { readSessionDetailRefusal } from '@/sync/engine/sessions/sessionHttpCompat';
import { fetchSettingsV2Content } from '@/sync/engine/settings/accountSettingsBaseline';
import { readSessionRecordHistoryResponse } from '@/sync/domains/session/listing/recordHistory';

const credentials = { token: 'startup-reader' };

describe.each(['old Home', 'new Home'])('%s startup answers', home => {
    const read = (body: object) => home === 'new Home' ? { ...body, futureField: true } : body;
    const cases = [
        {
            name: 'public and authenticated features',
            check: async () => {
                const result = await readServerFeaturesResponse(Response.json(read({ features: {}, capabilities: {} })));
                expect(result).toMatchObject({ ok: true, features: { features: {} } });
            },
        },
        {
            name: 'current cursor',
            check: async () => {
                const request = async () => Response.json(read({ cursor: 9, changesFloor: 4 }));
                await expect(fetchCurrentChangesCursor({ credentials, request })).resolves.toEqual({
                    status: 'ok', cursor: '9', changesFloor: 4,
                });
            },
        },
        {
            name: 'catch-up page',
            check: async () => {
                const request = async () => Response.json(read({ changes: [], nextCursor: 9 }));
                await expect(fetchChanges({ credentials, request, afterCursor: '4', limit: 20 })).resolves.toEqual({
                    status: 'ok', changes: [], nextCursor: '9',
                });
            },
        },
        {
            name: 'expired catch-up cursor',
            check: async () => {
                const request = async () => Response.json(read({ error: 'cursor-gone', currentCursor: 9 }), { status: 410 });
                await expect(fetchChanges({ credentials, request, afterCursor: '2', limit: 20 })).resolves.toEqual({
                    status: 'cursor-gone', currentCursor: '9',
                });
            },
        },
        {
            name: 'account profile',
            check: async () => {
                const request = async () => Response.json(read({ id: 'admitted-account' }));
                await expect(readAccountProfileForAdmission(credentials, request)).resolves.toMatchObject({
                    id: 'admitted-account',
                });
            },
        },
        {
            name: 'settings baseline',
            check: async () => {
                const request = async () => Response.json(read({ content: null, version: 3 }));
                await expect(fetchSettingsV2Content({ credentials, request })).resolves.toMatchObject({
                    content: null, version: 3,
                });
            },
        },
        {
            name: 'machine roster',
            check: async () => {
                const transitions = { v: 1, revision: 2, offline: null, online: { revision: 2, occurredAt: 12 } };
                const request = async () => Response.json([read({
                    id: 'startup-machine', revokedAt: null, metadata: null, daemonState: null,
                    presenceTransitions: read({ ...transitions, online: read(transitions.online) }),
                })]);
                await expect(readMachineCensus({ request, headers: {}, fresh: true })).resolves.toMatchObject({
                    rows: [{ id: 'startup-machine', presenceTransitions: transitions }],
                });
            },
        },
        {
            name: 'ACP catalog row',
            check: async () => {
                const request = async () => Response.json(read({ status: 'absent' }));
                await expect(readAcpCatalogRow({ request, assertCurrent: () => {} })).resolves.toEqual({ status: 'absent' });
            },
        },
        {
            name: 'MCP catalog row',
            check: async () => {
                const request = async () => Response.json(read({ status: 'deleted', revision: 3 }));
                await expect(fetchMcpServerCatalogRowV1({ request })).resolves.toEqual({ status: 'deleted', revision: 3 });
                const unknown = async () => Response.json(read({ status: 'new-access-policy', revision: 3 }));
                await expect(fetchMcpServerCatalogRowV1({ request: unknown })).rejects.toThrow();
            },
        },
        {
            name: 'connected Account purpose row',
            check: async () => {
                const harness = createHomeGovernanceHarness();
                installHomeGovernanceBoundaries(harness);
                try {
                    const accountId = 'startup-connected-account';
                    const serverId = await harness.addHome({
                        name: 'Startup Home', serverUrl: 'https://startup-catalog.test',
                        accountId, currentAccount: true, accountEncryptionMode: 'plain', active: false,
                    });
                    harness.answer(serverId, 'GET /v1/account/entity-rows/connected-accounts/purposes', {
                        body: read({ status: 'absent' }),
                    });
                    const row = await withConnectedAccountCatalogAccount({ serverId, accountId }, undefined,
                        context => readConnectedAccountCatalogRowInContext(context, 'purposes'));
                    expect(row).toEqual({ status: 'absent' });
                } finally {
                    await harness.reset();
                }
            },
        },
        {
            name: 'notification channel row',
            check: async () => {
                const request = async () => Response.json(read({ status: 'deleted', revision: 3 }));
                const isCurrent = () => true;
                await expect(readNotificationChannelCatalogRowInContext({ request, isCurrent }))
                    .resolves.toEqual({ status: 'deleted', revision: 3 });
                const unknown = async () => Response.json(read({ status: 'new-access-policy' }));
                await expect(readNotificationChannelCatalogRowInContext({ request: unknown, isCurrent })).rejects.toThrow();
            },
        },
        ...(['embedded', 'standalone', 'named'] as const).map(mode => ({
            name: `plugin intent census (${mode})`,
            check: async () => {
                const scope = { serverId: 'startup-home', accountId: 'startup-account' };
                const unreadable = 'example.agent.future';
                const sibling = 'example.agent.sibling';
                const pluginIds = [unreadable, sibling];
                const response = {
                    availabilityCursor: 3, hostingCapability: { enabled: false }, intent: null,
                    release: null, uiArtifacts: [], packageAssets: [],
                    currentDeclaration: { declarationDigestSha256: `sha256:${'a'.repeat(64)}` },
                };
                const page = read({
                    availabilityCursor: 3, pluginIds, failedPluginIds: [],
                    intentReads: [
                        { pluginId: unreadable, response: { ...response, currentDeclaration: home === 'new Home'
                            ? { declarationDigestSha256: 'not-a-digest', futureField: true } : response.currentDeclaration } },
                        { pluginId: sibling, response: read({ ...response, currentDeclaration: read(response.currentDeclaration) }) },
                    ],
                });
                const hydrator = createActivePluginAccountAvailabilityProjectionHydrator({
                    captureLifetime: () => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) }),
                    getServerSnapshot: () => ({ serverId: scope.serverId, generation: 1 }),
                    captureRequestAuthority: async () => ({ request: async path => {
                        const route = new URL(path, 'https://startup-home.test').pathname;
                        if (route === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
                            return Response.json(read({
                                availabilityCursor: 3, snapshots: [], ...(mode === 'embedded' ? { intentCensus: page } : {}),
                            }));
                        }
                        if (route === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'] && mode !== 'embedded') {
                            return Response.json(page);
                        }
                        throw new Error(`Unexpected startup endpoint: ${route}`);
                    } }),
                });
                const result = await hydrator.refresh(mode === 'named' ? { pluginIds } : undefined);
                expect(result?.intentCensusIncomplete).toBeUndefined();
                expect(result?.failedPluginIds).toEqual(home === 'new Home' ? [unreadable] : []);
                expect(result?.snapshot.intentReads.map(item => item.pluginId)).toEqual(home === 'new Home' ? [sibling] : pluginIds);
                expect(result?.snapshot.intentReads.find(item => item.pluginId === sibling)?.response.currentDeclaration)
                    .toEqual(response.currentDeclaration);
            },
        })),
        {
            name: 'Session organization snapshot',
            check: async () => {
                const snapshot = {
                    schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION, version: 3,
                    pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
                };
                const requestAtEndpoint = async () => Response.json(read({ snapshot: read(snapshot) }));
                await expect(fetchSessionOrganizationSnapshot({ credentials, requestAtEndpoint })).resolves.toEqual({ snapshot });
            },
        },
        {
            name: 'missing Session at the startup route',
            check: () => {
                expect(readSessionDetailRefusal(404, read({ error: 'Session not found' }))).toEqual({
                    errorCode: 'not_found',
                });
                expect(readSessionDetailRefusal(404, read({ error: 'access-policy-changed' }))).toBeNull();
            },
        },
        {
            name: 'record Session history page',
            check: () => {
                expect(readSessionRecordHistoryResponse(read({ sessions: [], nextCursor: null }))).toEqual({ sessions: [], nextCursor: null });
            },
        },
    ];

    it.each(cases)('reads $name', ({ check }) => check());
});
