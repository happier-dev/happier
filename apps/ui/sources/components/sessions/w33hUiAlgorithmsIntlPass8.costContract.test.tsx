import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

const perfPanelMockState = vi.hoisted(() => ({
    capturedItems: [] as unknown[],
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/components/browser/diagnostics/BrowserDiagnosticsFamilyPanel', () => ({
    browserDiagnosticsPanelStyles: { metricGrid: {} },
    BrowserDiagnosticsFamilyPanelFrame: (props: { items: unknown[]; renderItems: (items: unknown[]) => React.ReactNode }) => {
        perfPanelMockState.capturedItems.push(props.items);
        return React.createElement('Frame', null, props.renderItems(props.items));
    },
    DiagnosticsMetric: (props: { label: string; value: string }) => React.createElement('DiagnosticsMetric', props),
    fieldLabel: (key: string) => key,
    formatDurationMs: (value: number) => `${value}ms`,
    formatNumber: (value: number) => String(value),
}));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storage');
const { buildSessionListTreeRows } = await import('@/components/sessions/shell/drop-resolution/buildSessionListTreeRows');
const { treeRowId } = await import('@/components/sessions/shell/drop-resolution/treeRowId');
const { buildSessionListFilterEditorModel } = await import('@/components/sessions/shell/search/sessionListFilterEditorModel');
const { createSessionListViewFilterDefaults } = await import('@/components/sessions/shell/search/sessionListViewFilters');
const { useReachProjects } = await import('@/sync/domains/capabilities/reach/useReachProjection');
const { getLanguageDisplayNameForCode } = await import('@/constants/Languages');
const { formatProviderUsageAmount } = await import('@/sync/domains/connectedServices/accountUsage/formatProviderUsageAmount');
const { BrowserPerformancePanel } = await import('@/components/browser/diagnostics/BrowserPerformancePanel');

afterEach(async () => {
    vi.restoreAllMocks();
    perfPanelMockState.capturedItems = [];
    await standardCleanup();
});

describe('W33-H UI Pass 8 — O(N^2)/O(N^3) Projections & Guarded Intl Allocation Cost Contracts', () => {
    it('8. buildSessionListTreeRows builds implicit drop zones in O(R) instead of O(C*R + R^2) Map.values() scans', () => {
        const containerCount = 15;
        const sessionsPerContainer = 20;
        const items: SessionListIndexItem[] = [];
        const rowBoundsById = new Map<string, { x: number; y: number; width: number; height: number }>();

        let y = 0;
        for (let c = 0; c < containerCount; c += 1) {
            const folderId = `folder-${c}`;
            const groupKey = `group-${c}`;
            items.push({
                type: 'header',
                headerKind: 'folder',
                serverId: 'srv-1',
                folderId,
                groupKey,
                title: `Folder ${c}`,
            } as SessionListIndexItem);
            rowBoundsById.set(treeRowId.folder('srv-1', folderId), { x: 0, y, width: 320, height: 32 });
            y += 40;
            for (let s = 0; s < sessionsPerContainer; s += 1) {
                const sessionId = `sess-${c}-${s}`;
                items.push({
                    type: 'session',
                    serverId: 'srv-1',
                    sessionId,
                    groupKind: 'folder',
                    groupKey,
                    folderId,
                    folderDepth: 1,
                } as SessionListIndexItem);
                rowBoundsById.set(treeRowId.session('srv-1', sessionId), { x: 0, y, width: 320, height: 48 });
                y += 60;
            }
        }

        const originalValues = Map.prototype.values;
        let mapValuesEntryVisits = 0;
        const valuesSpy = vi.spyOn(Map.prototype, 'values').mockImplementation(function (this: Map<unknown, unknown>) {
            const iter = originalValues.call(this);
            const size = this.size;
            return {
                [Symbol.iterator]() {
                    return this;
                },
                next() {
                    const res = iter.next();
                    if (!res.done && size >= containerCount) {
                        mapValuesEntryVisits += 1;
                    }
                    return res;
                },
            } as MapIterator<unknown>;
        });

        try {
            const result = buildSessionListTreeRows({ items, rowBoundsById });
            expect(result.rows.length).toBe(containerCount * (1 + sessionsPerContainer));
            expect(result.dropZones.length).toBeGreaterThan(containerCount * 2);
            // BEFORE: ~100,000+ entry visits (O(C*R + R^2) fixed-point scan per row)
            // AFTER: O(R) single-pass bucket + adjacency map (<= 2,500 visits)
            expect(mapValuesEntryVisits).toBeLessThanOrEqual(2_500);
        } finally {
            valuesSpy.mockRestore();
        }
    });

    it('9. buildSessionListFilterEditorModel (team_drilldown) groups team audiences in O(A) instead of O(A^2)', () => {
        const teamCount = 120;
        const groupsPerTeam = 3;
        let candidateTeamIdReads = 0;

        const rawAudiences: Array<{
            kind: 'team' | 'group';
            serverId: string;
            teamId: string;
            groupId?: string;
            label: string;
        }> = [];
        for (let t = 0; t < teamCount; t += 1) {
            rawAudiences.push({ kind: 'team', serverId: 'srv-1', teamId: `team-${t}`, label: `Team ${t}` });
            for (let g = 0; g < groupsPerTeam; g += 1) {
                rawAudiences.push({
                    kind: 'group',
                    serverId: 'srv-1',
                    teamId: `team-${t}`,
                    groupId: `grp-${t}-${g}`,
                    label: `Group ${t}-${g}`,
                });
            }
        }

        const audiences = rawAudiences.map((item) => new Proxy(item, {
            get(target, prop, receiver) {
                if (prop === 'teamId') candidateTeamIdReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        }));

        const model = buildSessionListFilterEditorModel({
            filters: createSessionListViewFilterDefaults({
                scope: 'all_accessible',
                homeServerIds: ['srv-1'],
            }),
            includeInactive: true,
            labels: {
                all: 'All',
                mine: 'Mine',
                shared: 'Shared',
                needsMyAttention: 'Attention',
                home: 'Home',
                sharedWith: 'Shared with',
                tags: 'Tags',
                projects: 'Projects',
                source: 'Source',
                search: 'Search',
                noOptions: 'None',
                includeInactive: 'Include inactive',
                sourceAll: 'All',
                sourceHappier: 'Happier',
                sourceExternal: 'External',
                reset: 'Reset',
                done: 'Done',
                more: 'More',
            } as any,
            scopesAvailable: { all_accessible: true, assigned_to_me: true, following: true, involving_me: true, my_work: true },
            homes: [{ serverId: 'srv-1', label: 'Home 1' }],
            audiences: audiences as any,
            tags: [],
            sourceAvailable: true,
            audiencePresentation: 'team_drilldown',
        });

        const audienceOptions = model.rootStep.sections.flatMap((section) => section.kind === 'static' && section.id === 'audiences' ? section.options : []);
        expect(audienceOptions).toHaveLength(teamCount);
        const teamSection = audienceOptions[0]?.openStep?.sections[0];
        if (teamSection?.kind !== 'static') throw new Error('Expected a static Team audience section');
        expect(teamSection.options).toHaveLength(1 + groupsPerTeam);
        // BEFORE: 120 teams * 360 group candidates = 43,200+ teamId reads
        // AFTER: O(A) pre-bucket = <= 2,000 reads
        expect(candidateTeamIdReads).toBeLessThanOrEqual(2_000);
    });

    it('10. useReachProjects resolves organization labels in O(P + O) instead of O(P * O) rows.organizations.find()', async () => {
        const beforeState = storage.getState();
        const projectCount = 150;
        let orgKeyReads = 0;

        const scope = { serverId: 'srv-reach-w33h', accountId: 'acct-reach-w33h' };
        const workspaceRefs = Array.from({ length: projectCount }, (_, i) => ({
            id: `ws-${i}`,
            serverId: scope.serverId,
            machineId: `m-${i % 3}`,
            rootPath: `/repos/proj-${i}`,
            projectKey: `proj-${i}`,
            createdAtMs: 1000 + i,
        }));
        const organizations = Array.from({ length: projectCount }, (_, i) => {
            const raw = {
                key: { serverId: scope.serverId, projectKey: `proj-${i}` },
                value: { label: `Project Label ${i}` },
            };
            return new Proxy(raw, {
                get(target, prop, receiver) {
                    if (prop === 'key') orgKeyReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
        });

        storage.setState({
            settingsScope: scope,
            profileScope: scope,
            projectAccountRows: {
                scope,
                status: 'ready',
                coverage: 'complete',
                workspaceRefs,
                relationships: [],
                organizations: organizations as any,
                revisionsByPhysicalKey: {},
            },
        });

        try {
            const hook = await renderHook(() => useReachProjects(scope.serverId));
            expect(hook.getCurrent().projects).toHaveLength(projectCount);
            expect(hook.getCurrent().projects.find((p) => p.projectKey === 'proj-149')?.name).toBe('Project Label 149');
            // BEFORE: projectProjectListV1 + 150 * 75 = ~11,500+ org.key reads
            // AFTER: O(P + O) Map pre-index = <= 900 reads
            expect(orgKeyReads).toBeLessThanOrEqual(900);
        } finally {
            storage.setState(beforeState, true);
        }
    });

    it('11. Languages.getLanguageDisplayNameForCode caches Intl.DisplayNames per locale and invalidates on constructor swap', () => {
        const OriginalDisplayNames = Intl.DisplayNames;
        let constructions = 0;

        class SpyDisplayNames extends OriginalDisplayNames {
            constructor(...args: ConstructorParameters<typeof Intl.DisplayNames>) {
                super(...args);
                constructions += 1;
            }
        }

        Object.defineProperty(Intl, 'DisplayNames', {
            value: SpyDisplayNames,
            configurable: true,
            writable: true,
        });

        try {
            for (let i = 0; i < 60; i += 1) {
                const label = getLanguageDisplayNameForCode(i % 2 === 0 ? 'pt-BR' : 'fr-CA', 'en');
                expect(label.length).toBeGreaterThan(0);
            }
            // BEFORE: 120 constructions (2 per call)
            // AFTER: 2 cached instances (1 language + 1 region) for 'en'
            expect(constructions).toBeLessThanOrEqual(2);

            // Guard check: replacing constructor invalidates cache cleanly (Hermes/mock safety)
            let secondConstructions = 0;
            class SecondSpyDisplayNames extends OriginalDisplayNames {
                constructor(...args: ConstructorParameters<typeof Intl.DisplayNames>) {
                    super(...args);
                    secondConstructions += 1;
                }
            }
            Object.defineProperty(Intl, 'DisplayNames', {
                value: SecondSpyDisplayNames,
                configurable: true,
                writable: true,
            });
            expect(getLanguageDisplayNameForCode('pt-BR', 'en').length).toBeGreaterThan(0);
            expect(secondConstructions).toBe(2);

            // Missing Intl.DisplayNames (Hermes fallback) must not read stale cache
            Object.defineProperty(Intl, 'DisplayNames', {
                value: undefined,
                configurable: true,
                writable: true,
            });
            expect(getLanguageDisplayNameForCode('pt-BR', 'en')).toContain('Portuguese');
        } finally {
            Object.defineProperty(Intl, 'DisplayNames', {
                value: OriginalDisplayNames,
                configurable: true,
                writable: true,
            });
        }
    });

    it('12. formatProviderUsageAmount caches Intl.NumberFormat with constructor-identity guard', () => {
        const OriginalNumberFormat = Intl.NumberFormat;
        let constructions = 0;

        class SpyNumberFormat extends OriginalNumberFormat {
            constructor(...args: ConstructorParameters<typeof Intl.NumberFormat>) {
                super(...args);
                constructions += 1;
            }
        }

        Object.defineProperty(Intl, 'NumberFormat', {
            value: SpyNumberFormat,
            configurable: true,
            writable: true,
        });

        try {
            for (let i = 0; i < 50; i += 1) {
                const text = formatProviderUsageAmount(
                    { kind: 'remainingOfLimit', remaining: 1200 + i, limit: 5000 },
                    'credits',
                );
                expect(text).toBeTruthy();
            }
            // BEFORE: 100 constructions (2 per remainingOfLimit call)
            // AFTER: 1 cached constructor instance
            expect(constructions).toBe(1);

            let secondConstructions = 0;
            class SecondSpyNumberFormat extends OriginalNumberFormat {
                constructor(...args: ConstructorParameters<typeof Intl.NumberFormat>) {
                    super(...args);
                    secondConstructions += 1;
                }
            }
            Object.defineProperty(Intl, 'NumberFormat', {
                value: SecondSpyNumberFormat,
                configurable: true,
                writable: true,
            });
            expect(formatProviderUsageAmount({ kind: 'used', used: 42 }, 'credits')).toBeTruthy();
            expect(secondConstructions).toBe(1);
        } finally {
            Object.defineProperty(Intl, 'NumberFormat', {
                value: OriginalNumberFormat,
                configurable: true,
                writable: true,
            });
        }
    });

    it('13. BrowserPerformancePanel caches score Intl.NumberFormat and keeps present items array identity stable across unchanged events', async () => {
        const OriginalNumberFormat = Intl.NumberFormat;
        let scoreConstructions = 0;

        class SpyNumberFormat extends OriginalNumberFormat {
            constructor(...args: ConstructorParameters<typeof Intl.NumberFormat>) {
                super(...args);
                scoreConstructions += 1;
            }
        }

        Object.defineProperty(Intl, 'NumberFormat', {
            value: SpyNumberFormat,
            configurable: true,
            writable: true,
        });

        try {
            const events = [
                {
                    id: 'ev-1',
                    family: 'performance',
                    detail: {
                        fields: [
                            { key: 'clsScore', value: 0.042 },
                            { key: 'lcpMs', value: 1200 },
                        ],
                    },
                },
            ] as any;

            const screen = await renderScreen(
                <BrowserPerformancePanel testID="perf" events={events} family={{ family: 'performance', status: 'available', fidelity: 'injectedPage', trusted: true }} />,
            );
            for (let i = 0; i < 20; i += 1) {
                await screen.update(
                    <BrowserPerformancePanel testID="perf" events={events} family={{ family: 'performance', status: 'available', fidelity: 'injectedPage', trusted: true, reasonCode: `reading-${i}` }} />,
                );
            }
            // BEFORE: 21 Intl.NumberFormat constructions + 21 distinct `items` arrays
            // AFTER: 1 cached Intl.NumberFormat + referentially stable `items` array
            expect(scoreConstructions).toBe(1);
            expect(perfPanelMockState.capturedItems.length).toBeGreaterThanOrEqual(2);
            expect(perfPanelMockState.capturedItems[0]).toBe(perfPanelMockState.capturedItems[1]);
        } finally {
            Object.defineProperty(Intl, 'NumberFormat', {
                value: OriginalNumberFormat,
                configurable: true,
                writable: true,
            });
        }
    });
});
