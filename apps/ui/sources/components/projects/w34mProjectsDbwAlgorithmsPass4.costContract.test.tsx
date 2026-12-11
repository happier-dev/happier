import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

const trendMock = vi.hoisted(() => ({
    read: {
        kind: 'ready' as const,
        read: {
            trend: [] as Array<{ since: number; until: number; p95Ms?: number; errorRate?: number }>,
            routes: [] as Array<{
                method: string;
                route: string;
                result: { measurements?: { requestCount?: number; errorRate?: number; p95Ms?: number } };
            }>,
        },
    },
}));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('./deployments/useServiceCheckCollectorTrend', () => ({
    useServiceCheckCollectorTrend: () => trendMock.read,
    serviceCheckCollectorLatency: () => 42,
}));
vi.mock('@happier-dev/plugin-ui/presentation', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/plugin-ui/presentation')>();
    return {
        ...actual,
        StackedSeriesChart: () => null,
    };
});

import { buildProjectsTreeProjects, labelProjectCheckouts } from './projectsTreeRows';
import { useEnvironmentSecretBindingsEditor } from './deployments/useEnvironmentSecretBindingsEditor';
import { ServiceCheckKeyFlowSection } from './deployments/ServiceCheckKeyFlowSection';

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
});

describe('W34-M Pass 4: Projects Tree, Env Bindings Bulk Editor, and Key Flow Intl Cost Contracts', () => {
    it('5. projectsTreeRows: labelProjectCheckouts is O(C) and buildProjectsTreeProjects source lookup is O(P + S)', () => {
        // 5a. labelProjectCheckouts: count getter reads across 1,000 checkouts.
        const count = 1000;
        let branchReads = 0;
        const entries = Array.from({ length: count }, (_, i) => ({
            folder: `dir-${i}`,
            get branch() {
                branchReads += 1;
                return i % 5 === 0 ? 'main' : `feat-${i}`;
            },
        }));
        const labels = labelProjectCheckouts(entries);
        expect(labels[0]).toBe('main · dir-0');
        expect(labels[1]).toBe('feat-1');
        // Linear O(C): at most 2 * C reads (vs O(C^2) if inner scan re-read or scanned).
        expect(branchReads).toBeLessThanOrEqual(count * 2);

        // 5b. buildProjectsTreeProjects: 400 projects x 400 sources -> source.id read O(P + S), not O(P * S) = 160,000.
        const N = 400;
        let sourceIdReads = 0;
        const sources: ProjectSourceV1[] = Array.from({ length: N }, (_, i) => {
            const rawId = `src-${i}`;
            const base = {
                v: 1 as const,
                id: rawId,
                name: `Project ${i}`,
                kind: 'repository' as const,
                repository: { provider: 'github' as const, owner: 'org', name: `repo-${i}` },
                createdAtMs: 1,
                updatedAtMs: 1,
            } as unknown as ProjectSourceV1;
            Object.defineProperty(base, 'id', {
                enumerable: true,
                get() {
                    sourceIdReads += 1;
                    return rawId;
                },
            });
            return base;
        });
        const groups = Array.from({ length: N }, (_, i) => ({
            projectKey: { projectKey: `proj-${i}` },
            items: [{
                id: `ref-${i}`,
                serverId: 'srv-1',
                machineId: 'mach-1',
                rootPath: `/home/u/repo-${i}`,
                source: { sourceId: `src-${N - 1 - i}` },
            }],
        }));
        const projects = buildProjectsTreeProjects({
            groups,
            projectName: (ref) => ref.id,
            machine: () => ({ name: 'Dev', homeDir: '/home/u', online: true }),
            sources,
        });
        expect(projects).toHaveLength(N);
        // O(P + S): ~N reads to index + ~N reads inside link check = <= 4 * N (vs ~80,000+ for O(P*S)).
        expect(sourceIdReads).toBeLessThanOrEqual(N * 4);
    });

    it('6. useEnvironmentSecretBindingsEditor: bulkText() and stageBulk() run in linear O(N) over 250 bindings instead of O(N^2)', async () => {
        const N = 250;
        let stringifyCount = 0;
        let labelCalls = 0;
        const bindings: EnvironmentSecretBindingV1[] = Array.from({ length: N }, (_, i) => ({
            purpose: 'variable',
            name: `VAR_${i}`,
            phase: 'runtime',
            grantRef: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(`sec-${i}`), resourceRevision: 1 },
        }));

        const hook = await renderHook(() => useEnvironmentSecretBindingsEditor({
            bindings,
            scopeKey: 'env-1',
            onChangeBindings: () => {},
        }));

        const origStringify = JSON.stringify;
        vi.spyOn(JSON, 'stringify').mockImplementation((...args) => {
            stringifyCount += 1;
            return origStringify(...args);
        });

        const label = (src: Exclude<Extract<EnvironmentSecretBindingV1, { purpose: 'variable' }>['source'], { kind: 'value' }>) => {
            labelCalls += 1;
            return src.kind === 'secret' ? `secret:${(src.ref as { id?: string }).id ?? 'x'}` : src.kind;
        };

        const text = hook.getCurrent().bulkText(label);
        expect(text.split('\n')).toHaveLength(N);
        // Linear O(N): bulkText should NOT do O(N^2) JSON.stringify comparisons (<= 4 * N).
        expect(stringifyCount).toBeLessThanOrEqual(N * 4);

        stringifyCount = 0;
        labelCalls = 0;
        // Modify 1 line and remove 1 line, then stageBulk.
        const lines = text.split('\n');
        lines[0] = 'VAR_0 = plain_override';
        lines.pop();
        let res: { ok: boolean } | undefined;
        act(() => {
            res = hook.getCurrent().stageBulk(lines.join('\n'), undefined, label);
        });
        expect(res?.ok).toBe(true);
        // Linear O(N): labelCalls <= 3 * N (vs N^2/2 = 31,250+ when variables.find calls token(source, label) per line!).
        expect(labelCalls).toBeLessThanOrEqual(N * 3);
        expect(stringifyCount).toBeLessThanOrEqual(N * 6);
    });

    it('7. ServiceCheckKeyFlowSection: caches Intl.NumberFormat per locale across 40 route rows x 5 renders, handles ctor swap & Hermes absence', async () => {
        trendMock.read = {
            kind: 'ready',
            read: {
                trend: [],
                routes: Array.from({ length: 40 }, (_, i) => ({
                    method: 'GET',
                    route: `/api/v1/items/${i}`,
                    result: { measurements: { requestCount: 1000 + i, p95Ms: 25 } },
                })),
            },
        };

        const RealNumberFormat = Intl.NumberFormat;
        let ctorCalls = 0;
        const SpyNumberFormat = function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            ctorCalls += 1;
            return new RealNumberFormat(...args);
        } as unknown as typeof Intl.NumberFormat;

        Object.defineProperty(Intl, 'NumberFormat', { value: SpyNumberFormat, configurable: true, writable: true });
        try {
            const props = {
                scope: { serverId: 'srv-1', accountId: 'acc-1' },
                trend: {
                    periodMs: 60_000,
                    config: {
                        measure: { kind: 'route' as const, statistic: 'p95' as const },
                        threshold: { value: 500 },
                    },
                } as never,
                collectorLabel: 'prod-box',
                nowMs: 1_700_000_000_000,
                noTrafficInCheckWindow: false,
                limitTone: 'warning' as const,
            };

            const screen = await renderScreen(<ServiceCheckKeyFlowSection {...props} />);
            const afterFirstRender = ctorCalls;
            expect(afterFirstRender).toBeLessThanOrEqual(2);
            for (let r = 1; r <= 4; r += 1) {
                await screen.update(<ServiceCheckKeyFlowSection {...props} nowMs={props.nowMs + r * 1000} />);
            }
            // 40 routes * 4 additional renders = 160 formats -> 0 additional NumberFormat constructions (vs 202 before)!
            expect(ctorCalls).toBe(afterFirstRender);

            // Swap Intl.NumberFormat constructor -> cache must invalidate and use new constructor once.
            let ctor2Calls = 0;
            const SpyNumberFormat2 = function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
                ctor2Calls += 1;
                return new RealNumberFormat(...args);
            } as unknown as typeof Intl.NumberFormat;
            Object.defineProperty(Intl, 'NumberFormat', { value: SpyNumberFormat2, configurable: true, writable: true });
            await screen.update(<ServiceCheckKeyFlowSection {...props} nowMs={props.nowMs + 9000} />);
            // Every cached formatter on this page rebuilds once on the new constructor, as it did on first render.
            expect(ctor2Calls).toBe(afterFirstRender);

            // Hermes guard: Intl.NumberFormat undefined -> must not throw.
            Object.defineProperty(Intl, 'NumberFormat', { value: undefined, configurable: true, writable: true });
            await expect(
                screen.update(<ServiceCheckKeyFlowSection {...props} nowMs={props.nowMs + 10000} />),
            ).resolves.not.toThrow();
        } finally {
            Object.defineProperty(Intl, 'NumberFormat', { value: RealNumberFormat, configurable: true, writable: true });
        }
    });
});
