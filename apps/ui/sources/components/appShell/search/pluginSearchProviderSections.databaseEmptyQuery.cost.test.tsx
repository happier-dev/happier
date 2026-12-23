import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { widgetExecutionOrigin, widgetInstalledPackage } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { createDefaultDynamicSectionCache, SelectionList } from '@/components/ui/selectionList';
import type { PluginSurfaceOpenHandler } from '@/components/plugins/surfaces/openPluginSurface';
import type { PluginSurfaceContributedActionTransport } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import {
    DATABASE_PLUGIN_ID_V1,
    DATABASE_TARGETS_LIST_ACTION_ID_V1,
    UI_DATABASE_OPEN_ACTION_ID_V1,
    databaseActionLocalIdV1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-database-workbench/manifest';
import { buildUniversalSearchSections } from './buildUniversalSearchSections';
import { buildPluginSearchProviderSections } from './pluginSearchProviderSections';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const PLUGIN_ID = DATABASE_PLUGIN_ID_V1;
const MACHINE_ID = 'machine-db-empty-query';
const SERVER_ID = 'server-db-empty-query';
const OCCURRENCE_ID = 'workbench-occurrence-empty-query';
const LIST_QUALIFIED_ACTION_ID = buildQualifiedPluginContributionKey({
    pluginId: PLUGIN_ID,
    localId: databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1),
});

function createWorkbenchFixture() {
    const executionOrigin = widgetExecutionOrigin(PLUGIN_ID, MACHINE_ID);
    const origin = {
        phase: 'current' as const,
        serverId: SERVER_ID,
        machineId: MACHINE_ID,
        interactionEnabled: true,
        executionOrigin,
    };
    const openLocalId = databaseActionLocalIdV1(UI_DATABASE_OPEN_ACTION_ID_V1);
    const authorization = {
        generation: { targetGeneration: OCCURRENCE_ID, desiredGeneration: OCCURRENCE_ID, appliedGeneration: OCCURRENCE_ID },
        resourceSelections: [],
        scopedGrants: [],
        serviceAvailability: [],
        operatingSystemAuthorization: [],
    };
    const actions = Object.fromEntries(
        [DATABASE_TARGETS_LIST_ACTION_ID_V1, UI_DATABASE_OPEN_ACTION_ID_V1].map((id) => {
            const localId = databaseActionLocalIdV1(id);
            const declaration = PLUGIN_MANIFEST.contributes.actions!.find((action) => action.id === localId)!;
            return [`${PLUGIN_ID}/${localId}`, {
                ...PluginProjectedActionV2Schema.parse({
                    id: localId,
                    pluginId: PLUGIN_ID,
                    occurrenceId: OCCURRENCE_ID,
                    executionOrigin,
                    title: declaration.title,
                    scopes: declaration.scopes,
                    surfaces: declaration.surfaces,
                    execution: declaration.execution,
                    dangerLevel: declaration.dangerLevel,
                    readOnly: declaration.readOnly,
                    placementBindings: declaration.placementBindings,
                    available: true,
                    ...(localId === openLocalId ? { authorization } : {}),
                }),
                [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: origin,
            }];
        }),
    );
    const projection: PluginUiProjectionModel = {
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation: 1,
        actionsById: actions,
        installedPackagesById: {
            [PLUGIN_ID]: {
                ...widgetInstalledPackage(PLUGIN_ID, 'Database Workbench'),
                version: PLUGIN_MANIFEST.version,
                occurrenceId: OCCURRENCE_ID,
                executionOrigin,
            },
        },
    };
    const placement = {
        accountId: 'account-db-empty-query',
        serverId: SERVER_ID,
        machineId: MACHINE_ID,
        installationId: 'installation-db-empty-query',
    };
    return { origin, projection, placement };
}

function savedTarget(placement: ReturnType<typeof createWorkbenchFixture>['placement'], id: string, label: string) {
    return {
        target: { kind: 'connection', ownerAccountId: placement.accountId, connectionId: id },
        label,
        engine: 'postgresql',
        origin: { label: 'Saved connection' },
        placement,
        capabilities: [],
    };
}

function linkedTarget(
    placement: ReturnType<typeof createWorkbenchFixture>['placement'],
    id: string,
    label: string,
    projectName: string,
    environmentName: string,
) {
    return {
        target: {
            kind: 'managed_deployment',
            environment: { serverId: placement.serverId, projectSourceId: `source-${id}`, environmentId: id },
            targetLinkId: `link-${id}`,
            contribution: { pluginId: 'happier.deploy.neon', contributionId: 'database' },
            platformProjectId: `project-${id}`,
            branchId: `branch:${id}`,
            database: label,
        },
        label,
        engine: 'postgresql',
        origin: { label: 'Neon', projectName, environmentName },
        placement,
        capabilities: [],
    };
}

async function flushIdleWindow() {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
    });
}

describe('Command Palette database catalogue empty-query gate', () => {
    beforeAll(async () => {
        // Pre-warm the dynamic imports inside buildDatabaseCatalogueSection.resolve so
        // unguarded empty-query dispatches settle deterministically on RED.
        await Promise.all([
            import('@happier-dev/plugin-sdk/database'),
            import('@happier-dev/plugins-database-workbench/navigation'),
        ]);
    });

    it('declares an empty-query visibility guard while preserving the constant-seed client-filter contract', () => {
        const { origin, projection } = createWorkbenchFixture();
        const sections = buildPluginSearchProviderSections({
            projection,
            scopedLaunchFacts: origin,
            execute: vi.fn<PluginSurfaceContributedActionTransport>(),
            openSurface: vi.fn<PluginSurfaceOpenHandler>(),
            onCommitActivation: vi.fn(),
        });
        expect(sections).toHaveLength(1);
        const catalogue = sections[0]!;
        expect(catalogue.visibleWhen?.('')).toBe(false);
        expect(catalogue.visibleWhen?.('   ')).toBe(false);
        expect(catalogue.visibleWhen?.('prod')).toBe(true);
        expect(catalogue.seedFromInput?.('prod')).toBe('');
        expect(catalogue.refreshOnInputChange).toBe(false);
    });

    it('fires 0 catalog RPCs on empty/whitespace Cmd+K, paginates once on first non-empty query, filters locally, and hides on clear', async () => {
        const { origin, projection, placement } = createWorkbenchFixture();
        const page1Targets = [
            savedTarget(placement, 'conn-prod-db', 'prod-db'),
            linkedTarget(placement, 'env-prod-analytics', 'prod-analytics', 'North Project', 'Production'),
        ];
        const page2Targets = [
            savedTarget(placement, 'conn-staging-db', 'staging-db'),
            linkedTarget(placement, 'env-prod-replica', 'prod-replica', 'South Project', 'EU'),
        ];
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(async (_machineId, opts) => {
            const scope = (opts.input as { scope?: { kind?: string; cursor?: string } } | undefined)?.scope;
            if (!scope?.cursor) {
                return {
                    supported: true,
                    result: {
                        ok: true,
                        result: projectNativeJsonValueForTransport({
                            targets: page1Targets,
                            completeness: { complete: false, reason: 'page' },
                            nextCursor: 'page-2',
                        }),
                    },
                };
            }
            return {
                supported: true,
                result: {
                    ok: true,
                    result: projectNativeJsonValueForTransport({
                        targets: page2Targets,
                        completeness: { complete: true },
                    }),
                },
            };
        });
        const openSurface = vi.fn<PluginSurfaceOpenHandler>(async () => ({ ok: true }));
        const pluginSections = buildPluginSearchProviderSections({
            projection,
            scopedLaunchFacts: origin,
            execute,
            openSurface,
            onCommitActivation: vi.fn(),
        });
        const commands = [{ id: 'help', title: 'Help', emptyQuerySuggested: true, action: vi.fn() }];
        const cache = createDefaultDynamicSectionCache();
        const palette = (query: string) => (
            <SelectionList
                testID="cmdk-db-empty-query"
                inputValue={query}
                dynamicSectionCache={cache}
                autoFocusInputOnWeb
                disableTransitions
                rootStep={{
                    id: 'root',
                    inputPlaceholder: 'Search',
                    sections: buildUniversalSearchSections({
                        query,
                        commands,
                        sessions: [],
                        projects: [],
                        searchSettingsPages: () => [],
                        transcript: { status: 'absent' },
                        files: { status: 'absent' },
                        commits: { status: 'absent' },
                        pluginSections,
                        onCommitResult: vi.fn(),
                    }),
                }}
                onSelect={vi.fn()}
                onRequestClose={vi.fn()}
            />
        );

        const screen = await renderScreen(palette(''));
        try {
            await flushIdleWindow();
            expect(execute).toHaveBeenCalledTimes(0);
            expect(screen.getTextContent()).toContain('Help');
            expect(screen.getTextContent()).not.toContain('prod-db');
            expect(screen.getTextContent()).not.toContain('staging-db');

            await screen.update(palette('   '));
            await flushIdleWindow();
            expect(execute).toHaveBeenCalledTimes(0);
            expect(screen.getTextContent()).not.toContain('prod-db');

            await screen.update(palette('prod'));
            await vi.waitFor(() => {
                const text = screen.getTextContent();
                expect(text).toContain('prod-db');
                expect(text).toContain('North Project · Production');
                expect(text).toContain('South Project · EU');
            });
            expect(screen.getTextContent()).not.toContain('staging-db');
            expect(execute).toHaveBeenCalledTimes(2);
            expect(execute.mock.calls[0]?.[1]).toMatchObject({
                qualifiedActionId: LIST_QUALIFIED_ACTION_ID,
                input: { scope: { kind: 'catalog' } },
            });
            expect(execute.mock.calls[1]?.[1]).toMatchObject({
                qualifiedActionId: LIST_QUALIFIED_ACTION_ID,
                input: { scope: { kind: 'catalog', cursor: 'page-2' } },
            });

            // Refining the query filters client-side with 0 additional RPCs.
            await screen.update(palette('prod-db'));
            await vi.waitFor(() => expect(screen.getTextContent()).not.toContain('North Project · Production'));
            expect(screen.getTextContent()).toContain('prod-db');
            expect(screen.getTextContent()).not.toContain('South Project · EU');
            expect(execute).toHaveBeenCalledTimes(2);

            await screen.update(palette('staging'));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('staging-db'));
            expect(screen.getTextContent()).not.toContain('prod-db');
            expect(execute).toHaveBeenCalledTimes(2);

            // Clearing back to empty query hides the section with 0 extra RPCs.
            await screen.update(palette(''));
            await flushIdleWindow();
            expect(screen.getTextContent()).toContain('Help');
            expect(screen.getTextContent()).not.toContain('staging-db');
            expect(screen.getTextContent()).not.toContain('prod-db');
            expect(screen.getTextContent()).not.toContain('North Project · Production');
            expect(execute).toHaveBeenCalledTimes(2);

            // Re-typing within the same open palette reuses the settled catalogue with 0 extra RPCs.
            await screen.update(palette('prod-db'));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('prod-db'));
            expect(execute).toHaveBeenCalledTimes(2);
        } finally {
            await screen.unmount();
        }
    });

    it('aborts an in-flight catalog load when cleared before settlement and invalidates when resolverKey changes while hidden', async () => {
        const { origin, projection, placement } = createWorkbenchFixture();
        type TransportOutcome = Awaited<ReturnType<PluginSurfaceContributedActionTransport>>;
        const deferreds = [
            createDeferred<TransportOutcome>(),
            createDeferred<TransportOutcome>(),
            createDeferred<TransportOutcome>(),
        ];
        const signals: Array<AbortSignal | undefined> = [];
        let callIndex = 0;
        const execute = vi.fn<PluginSurfaceContributedActionTransport>((_machineId, opts) => {
            signals.push(opts.signal);
            const next = deferreds[callIndex++];
            if (!next) throw new Error(`Unexpected execute call #${callIndex}`);
            return next.promise;
        });
        const openSurface = vi.fn<PluginSurfaceOpenHandler>(async () => ({ ok: true }));
        const commands = [{ id: 'help', title: 'Help', emptyQuerySuggested: true, action: vi.fn() }];
        const cache = createDefaultDynamicSectionCache();
        const makePalette = (query: string, accountLifetimeRevision: number) => {
            const pluginSections = buildPluginSearchProviderSections({
                projection,
                scopedLaunchFacts: origin,
                accountLifetimeRevision,
                execute,
                openSurface,
                onCommitActivation: vi.fn(),
            });
            return (
                <SelectionList
                    testID="cmdk-db-inflight-cancel"
                    inputValue={query}
                    dynamicSectionCache={cache}
                    autoFocusInputOnWeb
                    disableTransitions
                    rootStep={{
                        id: 'root',
                        inputPlaceholder: 'Search',
                        sections: buildUniversalSearchSections({
                            query,
                            commands,
                            sessions: [],
                            projects: [],
                            searchSettingsPages: () => [],
                            transcript: { status: 'absent' },
                            files: { status: 'absent' },
                            commits: { status: 'absent' },
                            pluginSections,
                            onCommitResult: vi.fn(),
                        }),
                    }}
                    onSelect={vi.fn()}
                    onRequestClose={vi.fn()}
                />
            );
        };

        const screen = await renderScreen(makePalette('', 1));
        try {
            await flushIdleWindow();
            expect(execute).toHaveBeenCalledTimes(0);

            // Start a catalog load on non-empty query, then clear before settlement.
            await screen.update(makePalette('prod', 1));
            await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
            expect(signals[0]?.aborted).toBe(false);

            await screen.update(makePalette('', 1));
            expect(signals[0]?.aborted).toBe(true);

            // Late settlement from the aborted request must not leak into the palette.
            await act(async () => {
                deferreds[0]!.resolve({
                    supported: true,
                    result: {
                        ok: true,
                        result: projectNativeJsonValueForTransport({
                            targets: [savedTarget(placement, 'conn-stale', 'stale-prod-db')],
                            completeness: { complete: true },
                        }),
                    },
                });
            });
            await flushIdleWindow();
            expect(screen.getTextContent()).not.toContain('stale-prod-db');

            // Re-typing dispatches a fresh catalog load.
            await screen.update(makePalette('prod', 1));
            await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
            await act(async () => {
                deferreds[1]!.resolve({
                    supported: true,
                    result: {
                        ok: true,
                        result: projectNativeJsonValueForTransport({
                            targets: [savedTarget(placement, 'conn-fresh', 'fresh-prod-db')],
                            completeness: { complete: true },
                        }),
                    },
                });
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('fresh-prod-db'));
            expect(screen.getTextContent()).not.toContain('stale-prod-db');

            // Clear to empty query, rotate accountLifetimeRevision (resolverKey) while hidden:
            // must fire 0 RPCs while hidden, then fetch fresh on the next non-empty query.
            await screen.update(makePalette('', 1));
            await screen.update(makePalette('', 2));
            await flushIdleWindow();
            expect(execute).toHaveBeenCalledTimes(2);
            expect(screen.getTextContent()).not.toContain('fresh-prod-db');

            await screen.update(makePalette('prod', 2));
            await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(3));
            await act(async () => {
                deferreds[2]!.resolve({
                    supported: true,
                    result: {
                        ok: true,
                        result: projectNativeJsonValueForTransport({
                            targets: [savedTarget(placement, 'conn-rotated', 'rotated-prod-db')],
                            completeness: { complete: true },
                        }),
                    },
                });
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('rotated-prod-db'));
            expect(screen.getTextContent()).not.toContain('fresh-prod-db');
        } finally {
            await screen.unmount();
        }
    });
});
