import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveSessionCapabilitiesV1 } from '@happier-dev/protocol/reach/resolveSessionCapabilitiesV1';
import { SessionSkillPlanV1Schema } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';
import { SessionCapabilitiesGetOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionCapabilities';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { LazyDirectoryTreeEntry } from '@/hooks/ui/filesystem/lazyDirectoryTreeTypes';

const storeChooseMockState = vi.hoisted(() => ({
    rows: [] as any[],
    groups: [] as any[],
    lastConfig: null as any,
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
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true }).module;
});
vi.mock('@/components/capabilities/add/CapabilityAddModal', () => ({
    CapabilityAddModalBody: (props: { config: any }) => {
        storeChooseMockState.lastConfig = props.config;
        return React.createElement('CapabilityAddModalBody');
    },
    openCapabilityAddModalHost: vi.fn(() => ({ close: vi.fn() })),
}));
vi.mock('./catalog/storeRegistryLists', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./catalog/storeRegistryLists')>();
    return {
        ...actual,
        useAppList: () => ({
            items: [],
            curation: [],
            loading: false,
            hasNextPage: false,
            nextPage: vi.fn(),
            sourceFailures: [],
        }),
    };
});
vi.mock('./StoreKindPage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./StoreKindPage')>();
    return {
        ...actual,
        isStoreOwnSourceGroup: () => false,
        useRegistryRows: () => ({
            rows: storeChooseMockState.rows,
            groups: storeChooseMockState.groups,
        }),
        useSourceCatalog: () => ({
            sources: [],
            sourceTitle: (id: string) => id,
        }),
    };
});

const { StoreAppChooseModal } = await import('./StoreAppChooseModal');
const {
    resolveLazyDirectoryTreeMutationDirectories,
    replaceLazyDirectoryTreeDirectory,
} = await import('@/hooks/ui/filesystem/reconcileLazyDirectoryTree');
const { weekdayName } = await import('@/components/workflows/triggers/formatTriggerSummary');
const { joinList } = await import('@/utils/text/joinList');
const { formatAgentNameListParts } = await import('@/components/capabilities/identity/agentNameList');
const { formatSessionReminderPresetRuleLabel } = await import('@/sync/domains/session/organization/sessionReminderPreset');
const { buildSessionCapabilitiesModel } = await import('@/components/sessions/capabilities/sessionCapabilitiesModel');
const { CapabilityReachLegend } = await import('@/components/capabilities/reach/CapabilityReachLegend');

afterEach(async () => {
    vi.restoreAllMocks();
    await standardCleanup();
});

describe('W31-Z UI Pass 7 — O(N^2) Projections & Intl Allocation Cost Contracts', () => {
    it('5. StoreAppChooseModal groups rows in O(R + G) instead of O(G * R)', async () => {
        const groupCount = 30;
        const rowCount = 400;
        let groupPropReads = 0;

        storeChooseMockState.groups = Array.from({ length: groupCount }, (_, i) => ({
            key: `group-${i}`,
            title: `Group ${i}`,
        }));
        storeChooseMockState.rows = Array.from({ length: rowCount }, (_, i) => {
            const raw = {
                key: `row-${i}`,
                title: `App ${i}`,
                description: null,
                mark: null,
                group: `group-${i % groupCount}`,
                open: () => {},
                item: { sourceId: 'src-1', itemId: `app-${i}` },
            };
            return new Proxy(raw, {
                get(target, prop, receiver) {
                    if (prop === 'group') groupPropReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            });
        });

        await renderScreen(
            <StoreAppChooseModal
                onClose={vi.fn()}
                setChrome={vi.fn()}
                params={{ onChoose: vi.fn() }}
            />,
        );

        expect(storeChooseMockState.lastConfig?.catalog?.groups).toHaveLength(groupCount);
        expect(storeChooseMockState.lastConfig?.catalog?.groups[0]?.itemKeys).toHaveLength(14);
        // Before fix: 30 * 400 = 12,000 `.group` reads. After fix: 400 reads (single pass).
        expect(groupPropReads).toBeLessThanOrEqual(rowCount * 2);
    });

    it('6. reconcileLazyDirectoryTree avoids O(P * L + D * L) directory key scans and O(L * pruned) pruning scans', () => {
        const loadedCount = 300;
        const directoryEntriesByPath = new Map<string, LazyDirectoryTreeEntry[]>();
        const expandedDirectories = new Set<string>();
        directoryEntriesByPath.set('', []);
        for (let i = 0; i < loadedCount; i += 1) {
            const dir = `pkg-${i}/src/sub`;
            const parent = `pkg-${i}/src`;
            const top = `pkg-${i}`;
            directoryEntriesByPath.set(top, [{ path: parent, name: 'src', type: 'directory' }]);
            directoryEntriesByPath.set(parent, [{ path: dir, name: 'sub', type: 'directory' }]);
            directoryEntriesByPath.set(dir, [{ path: `${dir}/file.ts`, name: 'file.ts', type: 'file' }]);
            expandedDirectories.add(top);
            expandedDirectories.add(parent);
            expandedDirectories.add(dir);
        }

        let keysCalls = 0;
        const origKeys = directoryEntriesByPath.keys.bind(directoryEntriesByPath);
        vi.spyOn(directoryEntriesByPath, 'keys').mockImplementation(() => {
            keysCalls += 1;
            return origKeys();
        });

        const paths = Array.from({ length: 300 }, (_, i) => `pkg-${i}/src/sub/new-${i}.ts`);
        const resolved = resolveLazyDirectoryTreeMutationDirectories({
            paths,
            directoryEntriesByPath,
            expandedDirectories,
            loadingDirectories: new Set(),
            rootDirectoryPath: '',
        });

        expect(resolved.stale).toHaveLength(300);
        expect(resolved.reload).toHaveLength(300);
        // Before fix: keys() called 600 times across 901 entries (~540,600 visits).
        // After fix: O(depth) ancestor walk uses Map.has() directly -> 0 full key scans.
        expect(keysCalls).toBe(0);

        const baseMap = new Map<string, LazyDirectoryTreeEntry[]>();
        const rootEntries: LazyDirectoryTreeEntry[] = [];
        for (let i = 0; i < 100; i += 1) {
            rootEntries.push({ path: `dir-${i}`, name: `dir-${i}`, type: 'directory' });
            baseMap.set(`dir-${i}`, [{ path: `dir-${i}/a.ts`, name: 'a.ts', type: 'file' }]);
            baseMap.set(`dir-${i}/nested`, [{ path: `dir-${i}/nested/b.ts`, name: 'b.ts', type: 'file' }]);
        }
        baseMap.set('', rootEntries);
        const keptEntries = rootEntries.slice(50);
        const replaced = replaceLazyDirectoryTreeDirectory({
            directoryEntriesByPath: baseMap,
            directoryPath: '',
            entries: keptEntries,
        });
        expect(replaced.prunedDirectoryRoots).toHaveLength(50);
        expect(replaced.directoryEntriesByPath.has('dir-0')).toBe(false);
        expect(replaced.directoryEntriesByPath.has('dir-0/nested')).toBe(false);
        expect(replaced.directoryEntriesByPath.has('dir-50')).toBe(true);
        expect(replaced.directoryEntriesByPath.has('dir-50/nested')).toBe(true);
    });

    it('7. formatTriggerSummary.weekdayName caches Intl.DateTimeFormat per locale', () => {
        const OriginalDTF = Intl.DateTimeFormat;
        let dtfCount = 0;
        const TrackedDTF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
            dtfCount += 1;
            return new OriginalDTF(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, value: TrackedDTF });

        try {
            for (let i = 0; i < 100; i += 1) {
                expect(weekdayName(i % 7)).toBeTruthy();
            }
            // Before fix: 100 constructions. After fix: 1 cached formatter per active locale.
            expect(dtfCount).toBe(1);
        } finally {
            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, value: OriginalDTF });
        }
    });

    it('8. joinList caches Intl.ListFormat per locale', () => {
        const OriginalLF = (Intl as any).ListFormat;
        let lfCount = 0;
        const TrackedLF = function (this: unknown, locales?: Intl.LocalesArgument, options?: any) {
            lfCount += 1;
            return new OriginalLF(locales, options);
        };
        Object.defineProperty(Intl, 'ListFormat', { configurable: true, value: TrackedLF });
        try {
            for (let i = 0; i < 100; i += 1) {
                expect(joinList(['Claude', 'Codex', 'OpenCode'], 'en')).toBe('Claude, Codex, and OpenCode');
            }
            expect(lfCount).toBe(1);
            expect(joinList(['Claude', 'Codex'], 'de')).toBeTruthy();
            expect(lfCount).toBe(2);
        } finally {
            Object.defineProperty(Intl, 'ListFormat', { configurable: true, value: OriginalLF });
        }
    });

    it('9. formatAgentNameListParts reuses cached Intl.ListFormat and avoids O(N^2) tokens.indexOf scans', () => {
        const OriginalLF = (Intl as any).ListFormat;
        let lfCount = 0;
        const TrackedLF = function (this: unknown, locales?: Intl.LocalesArgument, options?: any) {
            lfCount += 1;
            return new OriginalLF(locales, options);
        };
        Object.defineProperty(Intl, 'ListFormat', { configurable: true, value: TrackedLF });
        const indexOfSpy = vi.spyOn(Array.prototype, 'indexOf');
        let indexOfCallsDuringFormat = 0;
        try {
            const names = Array.from({ length: 40 }, (_, i) => `Agent-${i}`);
            for (let i = 0; i < 50; i += 1) {
                indexOfSpy.mockClear();
                const parts = formatAgentNameListParts(names, 'en');
                indexOfCallsDuringFormat += indexOfSpy.mock.calls.length;
                expect(parts.filter((part) => part.kind === 'name')).toHaveLength(40);
            }
            // Before fix: 50 ListFormat constructions + 50 * 40 = 2,000 Array.prototype.indexOf calls.
            expect(lfCount).toBe(1);
            expect(indexOfCallsDuringFormat).toBe(0);
        } finally {
            Object.defineProperty(Intl, 'ListFormat', { configurable: true, value: OriginalLF });
        }
    });

    it('10. formatSessionReminderPresetRuleLabel caches Intl.DateTimeFormat across repeated calls', () => {
        const OriginalDTF = Intl.DateTimeFormat;
        let dtfCount = 0;
        const TrackedDTF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
            dtfCount += 1;
            return new OriginalDTF(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, value: TrackedDTF });
        const nowMs = new Date(2026, 8, 8, 14, 30, 0, 0).getTime();
        try {
            for (let i = 0; i < 100; i += 1) {
                expect(
                    formatSessionReminderPresetRuleLabel(
                        { kind: 'next_calendar_weekday', weekday: i % 7, weeksAhead: 2, minuteOfDay: 540 },
                        nowMs,
                        'en-US',
                    ),
                ).toContain('9:00 AM');
            }
            // Before fix: 300 constructions (time + weekday + resolvedOptions). After fix: <= 3.
            expect(dtfCount).toBeLessThanOrEqual(3);
        } finally {
            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, value: OriginalDTF });
        }
    });

    it('11. buildSessionCapabilitiesModel caches Intl.NumberFormat for capability token counts', () => {
        const OriginalNF = Intl.NumberFormat;
        let nfCount = 0;
        const TrackedNF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
            nfCount += 1;
            return new OriginalNF(locales, options);
        } as unknown as typeof Intl.NumberFormat;
        Object.defineProperty(Intl, 'NumberFormat', { configurable: true, value: TrackedNF });

        const context = { machineId: 'm1', machinePlatform: 'posix' as const, projectKey: 'p1', directory: '/repo', agentId: 'codex' };
        const names = {
            machineName: () => 'MacBook',
            projectName: () => 'Project',
            agentName: () => 'Codex',
            agentNames: (ids: readonly string[]) => ids.map(() => 'Codex'),
            folderLabel: () => '~/repo',
        };
        const rule = { id: 'project', target: { t: 'project' as const, projectKey: 'p1' }, enabled: true, createdAt: 1, updatedAt: 1 };
        const resolved = resolveSessionCapabilitiesV1({
            context,
            selection: {},
            agentAcceptsUserMcp: true,
            mcp: {
                v: 1,
                strictMode: false,
                servers: [{
                    id: 'linear',
                    name: 'linear',
                    title: 'Linear',
                    transport: 'http',
                    remote: { url: 'https://example.test/mcp', headers: {} },
                    env: {},
                    createdAt: 1,
                    updatedAt: 1,
                }],
                bindings: [{ ...rule, serverId: 'linear' }],
            },
            skills: { items: [{ skillId: 'review', name: 'Review' }], rules: [{ ...rule, skillId: 'review' }] },
        });
        const view = SessionCapabilitiesGetOutputV1Schema.parse({
            ok: true,
            mcp: { items: resolved.mcp.items.map(({ effectiveConfig: _config, ...item }) => item) },
            skills: {
                items: resolved.skills.items,
                plan: SessionSkillPlanV1Schema.parse({ plan: 'session_dir', items: [], nativeDisables: [], diagnostics: [] }),
            },
            pendingApply: { mcp: false, skills: false },
            applyTiming: { mcp: { t: 'next_turn' }, skills: { t: 'applied_now' } },
        });
        if (!view.ok) throw new Error('Invalid fixture');

        try {
            for (let i = 0; i < 100; i += 1) {
                const model = buildSessionCapabilitiesModel({
                    view,
                    selection: {},
                    context,
                    names,
                    state: 'ready',
                    readOnly: false,
                    rules: () => [rule],
                    mcpStatus: () => [],
                    skillStatus: () => [],
                    cost: (kind) => (kind === 'mcp_server' ? { toolCount: 3, tokensPerTurn: 1450 } : { tokensWhenUsed: 42 }),
                });
                expect(model.costLine).toBeTruthy();
            }
            // Before fix: 100 Intl.NumberFormat constructions. After fix: 1.
            expect(nfCount).toBe(1);
        } finally {
            Object.defineProperty(Intl, 'NumberFormat', { configurable: true, value: OriginalNF });
        }
    });

    it('12. CapabilityReachLegend caches Intl.DateTimeFormat across offline machine rows', async () => {
        const OriginalDTF = Intl.DateTimeFormat;
        let dtfCount = 0;
        const TrackedDTF = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
            dtfCount += 1;
            return new OriginalDTF(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, value: TrackedDTF });

        const now = Date.now();
        const rows = Array.from({ length: 30 }, (_, i) => ({
            machineId: `m-${i}`,
            name: `Machine ${i}`,
            offline: true,
            lastSeenAt: i < 15 ? now - 60_000 : now - 5 * 86_400_000,
            agentIds: ['claude'],
            count: 3,
        }));

        try {
            await renderScreen(
                <CapabilityReachLegend rows={rows} testID="w31z-reach-legend" />,
            );
            // Before fix: 30 Intl.DateTimeFormat constructions (1 per offline row).
            // After fix: <= 2 cached formatters (same-day time + other-day date).
            expect(dtfCount).toBeLessThanOrEqual(2);
        } finally {
            Object.defineProperty(Intl, 'DateTimeFormat', { configurable: true, value: OriginalDTF });
        }
    });
});
