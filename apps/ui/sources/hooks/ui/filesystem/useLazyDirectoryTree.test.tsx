import * as React from 'react';
import type { FilesystemDirectoryContinuation } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderHook, renderScreen } from '@/dev/testkit';
import { useLazyDirectoryTree } from './useLazyDirectoryTree';
import type { LazyDirectoryTreeEntry, LazyDirectoryTreeLoadResult } from './lazyDirectoryTreeTypes';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('useLazyDirectoryTree', () => {
    const directory = (path: string): LazyDirectoryTreeEntry => ({ path, name: path.split('/').at(-1)!, type: 'directory' });
    const file = (path: string): LazyDirectoryTreeEntry => ({ path, name: path.split('/').at(-1)!, type: 'file' });

    it('appends a continued page under its expanded folder', async () => {
        const continuation = { type: 'file', name: 'first.ts' } as const;
        const loadDirectoryEntries = async (
            path: string, _signal: AbortSignal, _context?: unknown, cursor?: FilesystemDirectoryContinuation,
        ): Promise<LazyDirectoryTreeLoadResult> => {
            if (!path) return { ok: true, entries: [directory('src'), file('sibling.ts')] };
            if (cursor) return { ok: true, entries: [file('src/first.ts'), file('src/last.ts')] };
            return { ok: true, entries: [file('src/first.ts')], truncated: true, nextContinuation: continuation };
        };
        const getCachedEntries = () => null;
        const hook = await renderHook(() => useLazyDirectoryTree({
            scopeKey: 'workspace', enabled: true, rootDirectoryPath: '',
            getCachedEntries, loadDirectoryEntries,
        }));
        await act(async () => { await hook.getCurrent().toggleDirectory('src'); });
        expect(hook.getCurrent().nodes.map(node => node.path)).toEqual([
            'src', 'src/first.ts', 'src\u0000more', 'sibling.ts',
        ]);
        await act(async () => { await hook.getCurrent().loadMoreDirectory('src', continuation); });
        expect(hook.getCurrent().nodes.map(node => node.path)).toEqual([
            'src', 'src/first.ts', 'src/last.ts', 'sibling.ts',
        ]);
        await hook.unmount();
    });

    it('does not list preview ancestors while the selected identity roots are pending', async () => {
        const home = '/var/lib/happier/members/member';
        const reads: string[] = [];
        let settle!: (result: LazyDirectoryTreeLoadResult) => void;
        const pending = new Promise<LazyDirectoryTreeLoadResult>(resolve => { settle = resolve; });
        const expandedPaths = ['/', '/var', '/var/lib', '/var/lib/happier', '/var/lib/happier/members', home];
        const getCachedEntries = (path: string): LazyDirectoryTreeEntry[] | null => path === ''
            ? [{ path: '/', name: '/', type: 'directory', source: 'preview' }] : null;
        const loadDirectoryEntries = async (path: string): Promise<LazyDirectoryTreeLoadResult> => {
            reads.push(path);
            return path === '' ? pending : { ok: true, entries: [] };
        };
        const onExpandedPathsChange = () => {};
        const hook = await renderHook(() => useLazyDirectoryTree({
            scopeKey: 'member-preview', enabled: true, rootDirectoryPath: '', expandedPaths,
            onExpandedPathsChange, getCachedEntries, loadDirectoryEntries,
        }));
        expect(reads).toEqual(['']);
        await act(async () => {
            settle({ ok: true, entries: [{ path: home, name: 'member', type: 'directory', source: 'remote' }] });
        });
        expect(reads).toEqual(['', home]);
        expect(hook.getCurrent().nodes.map(node => node.path)).toContain(home);
    });

    it('loads independent expanded directories concurrently instead of strictly sequentially (F8)', async () => {
        const started: string[] = [];
        const resolvers = new Map<string, (result: LazyDirectoryTreeLoadResult) => void>();
        const getCachedEntries = (path: string): LazyDirectoryTreeEntry[] | null => path === ''
            ? [directory('a'), directory('b'), directory('c')] : null;
        const loadDirectoryEntries = async (path: string): Promise<LazyDirectoryTreeLoadResult> => {
            started.push(path);
            if (path === '') return { ok: true, entries: [directory('a'), directory('b'), directory('c')] };
            return await new Promise<LazyDirectoryTreeLoadResult>(resolve => { resolvers.set(path, resolve); });
        };
        const hook = await renderHook(() => useLazyDirectoryTree({
            scopeKey: 'parallel-expanded',
            enabled: true,
            rootDirectoryPath: '',
            expandedPaths: ['a', 'b', 'c'],
            onExpandedPathsChange: () => {},
            getCachedEntries,
            loadDirectoryEntries,
        }));
        try {
            // All three independent expanded sibling folders must start before any one of them settles.
            await vi.waitFor(() => {
                expect(started).toContain('a');
                expect(started).toContain('b');
                expect(started).toContain('c');
            });
            await act(async () => {
                resolvers.get('c')?.({ ok: true, entries: [file('c/3.ts')] });
                resolvers.get('a')?.({ ok: true, entries: [file('a/1.ts')] });
                resolvers.get('b')?.({ ok: true, entries: [file('b/2.ts')] });
            });
            expect(hook.getCurrent().nodes.map(node => node.path)).toEqual([
                'a', 'a/1.ts', 'b', 'b/2.ts', 'c', 'c/3.ts',
            ]);
        } finally {
            for (const resolve of resolvers.values()) resolve({ ok: true, entries: [] });
            await hook.unmount();
        }
    });

    it('reconciles only the nearest loaded ancestor and queues writes during an inline edit', async () => {
        const entries = new Map<string, LazyDirectoryTreeEntry[]>([
            ['', [directory('src'), directory('other')]],
            ['src', [file('src/old.ts')]],
        ]);
        const loaded: string[] = [];
        const loadDirectoryEntries = async (path: string): Promise<LazyDirectoryTreeLoadResult> => {
            loaded.push(path);
            return { ok: true, entries: entries.get(path) ?? [] };
        };
        const getCachedEntries = (path: string) => entries.get(path) ?? null;
        const hook = await renderHook(({ paused }: { paused: boolean }) => useLazyDirectoryTree({
            scopeKey: 'workspace', enabled: true, rootDirectoryPath: '', getCachedEntries,
            loadDirectoryEntries, reconciliationPaused: paused,
        }), { initialProps: { paused: false } });
        await act(async () => { await hook.getCurrent().toggleDirectory('src'); });
        loaded.length = 0;
        entries.set('src', [file('src/old.ts'), file('src/new.ts')]);
        await hook.rerender({ paused: true });
        await act(async () => { hook.getCurrent().reconcilePaths(['src/new.ts', 'src/nested/another.ts']); });
        expect(loaded).toEqual([]);
        await hook.rerender({ paused: false });
        expect(loaded).toEqual(['src']);
        expect(hook.getCurrent().nodes.map(node => node.path)).toContain('src/new.ts');
        expect(hook.getCurrent().arrivedPaths.has('src/new.ts')).toBe(true);
    });

    it('marks collapsed cached directories stale and reloads them on expand', async () => {
        let children = [file('src/old.ts')];
        const loaded: string[] = [];
        const getCachedEntries = (path: string) => path === '' ? [directory('src')] : null;
        const loadDirectoryEntries = async (path: string): Promise<LazyDirectoryTreeLoadResult> => {
            loaded.push(path);
            return { ok: true, entries: path === '' ? [directory('src')] : children };
        };
        const hook = await renderHook(() => useLazyDirectoryTree({ scopeKey: 'workspace', enabled: true,
            rootDirectoryPath: '', getCachedEntries, loadDirectoryEntries }));
        await act(async () => { await hook.getCurrent().toggleDirectory('src'); });
        await act(async () => { await hook.getCurrent().toggleDirectory('src'); });
        loaded.length = 0;
        children = [file('src/new.ts')];
        await act(async () => { hook.getCurrent().reconcilePaths(['src/new.ts']); });
        expect(loaded).toEqual([]);
        await act(async () => { await hook.getCurrent().toggleDirectory('src'); });
        expect(loaded).toEqual(['src']);
        expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['src', 'src/new.ts']);
    });

    it('re-reads every expanded folder, nested ones included, on a reload (QA-BREADTH Q11 stale home)', async () => {
        const entries = new Map<string, LazyDirectoryTreeEntry[]>([
            ['', [directory('home')]],
            ['home', [directory('home/me')]],
            ['home/me', [directory('home/me/old')]],
        ]);
        const loaded: string[] = [];
        const loadDirectoryEntries = async (path: string): Promise<LazyDirectoryTreeLoadResult> => {
            loaded.push(path);
            return { ok: true, entries: entries.get(path) ?? [] };
        };
        const getCachedEntries = () => null;
        const hook = await renderHook(({ reloadToken }: { reloadToken: number }) => useLazyDirectoryTree({
            scopeKey: 'machine', enabled: true, rootDirectoryPath: '', getCachedEntries,
            loadDirectoryEntries, reloadToken,
        }), { initialProps: { reloadToken: 0 } });
        await act(async () => { await hook.getCurrent().toggleDirectory('home'); });
        await act(async () => { await hook.getCurrent().toggleDirectory('home/me'); });
        entries.set('home/me', [directory('home/me/new'), directory('home/me/old')]);
        loaded.length = 0;
        await hook.rerender({ reloadToken: 1 });
        for (let index = 0; index < 5; index += 1) await act(async () => { await Promise.resolve(); });
        expect(loaded.filter(path => path === 'home/me')).toHaveLength(1);
        expect(hook.getCurrent().nodes.map(node => node.path)).toContain('home/me/new');
    });

    it('prunes removed directory descendants so recreating the directory cannot resurrect old rows', async () => {
        let root = [directory('src')];
        let children = [file('src/old.ts')];
        let childError = false;
        const getCachedEntries = () => null;
        const loadDirectoryEntries = async (path: string): Promise<LazyDirectoryTreeLoadResult> => path !== '' && childError
            ? { ok: false, error: 'deleted_during_refresh' } : { ok: true, entries: path === '' ? root : children };
        const hook = await renderHook(() => useLazyDirectoryTree({ scopeKey: 'workspace', enabled: true,
            rootDirectoryPath: '', getCachedEntries, loadDirectoryEntries }));
        await act(async () => { await hook.getCurrent().toggleDirectory('src'); });
        childError = true;
        await act(async () => { await hook.getCurrent().retryDirectory('src'); });
        root = [];
        await act(async () => { hook.getCurrent().reconcilePaths(['src']); });
        expect(hook.getCurrent().nodes).toEqual([]);
        root = [directory('src')];
        children = [file('src/recreated.ts')];
        childError = false;
        await act(async () => { hook.getCurrent().reconcilePaths(['src']); });
        await vi.waitFor(() => expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['src', 'src/recreated.ts']));
    });

    it('coalesces mutations during a directory request to one trailing reload', async () => {
        let resolvePending: ((value: LazyDirectoryTreeLoadResult) => void) | undefined;
        let requests = 0;
        const getCachedEntries = () => [file('old.ts')];
        const loadDirectoryEntries = async (): Promise<LazyDirectoryTreeLoadResult> => {
            requests += 1;
            if (requests === 2) return await new Promise(resolve => { resolvePending = resolve; });
            return { ok: true, entries: [file('new.ts')] };
        };
        const hook = await renderHook(() => useLazyDirectoryTree({ scopeKey: 'workspace', enabled: true,
            rootDirectoryPath: '', getCachedEntries, loadDirectoryEntries }));
        await act(async () => { hook.getCurrent().reconcilePaths(['first.ts']); });
        await act(async () => { hook.getCurrent().reconcilePaths(['second.ts', 'third.ts']); });
        expect(requests).toBe(2);
        await act(async () => { resolvePending!({ ok: true, entries: [file('intermediate.ts')] }); });
        expect(requests).toBe(3);
        expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['new.ts']);
    });

    it('retains a write that settles before the first root listing finishes', async () => {
        let resolveInitial: ((value: LazyDirectoryTreeLoadResult) => void) | undefined;
        let requests = 0;
        const getCachedEntries = () => null;
        const loadDirectoryEntries = async (): Promise<LazyDirectoryTreeLoadResult> => {
            requests += 1;
            if (requests === 1) return await new Promise(resolve => { resolveInitial = resolve; });
            return { ok: true, entries: [file('created.ts')] };
        };
        const hook = await renderHook(() => useLazyDirectoryTree({ scopeKey: 'workspace', enabled: true,
            rootDirectoryPath: '', getCachedEntries, loadDirectoryEntries }));
        await act(async () => { hook.getCurrent().reconcilePaths(['created.ts']); });
        await act(async () => { resolveInitial!({ ok: true, entries: [] }); });
        expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['created.ts']);
    });

    it.each([
        { name: 'stays open', collapse: false },
        { name: 'is closed and opened again', collapse: true },
    ])('shows a file written during a folder’s first listing when the folder $name', async ({ collapse }) => {
        const settleSrc: ((result: LazyDirectoryTreeLoadResult) => void)[] = [];
        const reads: string[] = [];
        const loadDirectoryEntries = async (path: string): Promise<LazyDirectoryTreeLoadResult> => {
            reads.push(path);
            if (path === '') return { ok: true, entries: [directory('src')] };
            return await new Promise<LazyDirectoryTreeLoadResult>(resolve => { settleSrc.push(resolve); });
        };
        const getCachedEntries = () => null;
        const hook = await renderHook(() => {
            const [expandedPaths, setExpandedPaths] = React.useState<readonly string[]>([]);
            return useLazyDirectoryTree({ scopeKey: 'write-during-first-listing', enabled: true, rootDirectoryPath: '',
                expandedPaths, onExpandedPathsChange: setExpandedPaths, getCachedEntries, loadDirectoryEntries });
        });
        await act(async () => { void hook.getCurrent().toggleDirectory('src'); });
        expect(settleSrc).toHaveLength(1);
        if (collapse) await act(async () => { void hook.getCurrent().toggleDirectory('src'); });
        await act(async () => { hook.getCurrent().reconcilePaths(['src/new.ts']); });
        await act(async () => { settleSrc[0]({ ok: true, entries: [file('src/old.ts')] }); });
        if (collapse) await act(async () => { void hook.getCurrent().toggleDirectory('src'); });
        await act(async () => { settleSrc[1]?.({ ok: true, entries: [file('src/new.ts'), file('src/old.ts')] }); });
        expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['src', 'src/new.ts', 'src/old.ts']);
        expect(reads).toEqual(['', 'src', 'src']);
    });

    it('drops reconciliation results when the workspace changes while awaiting', async () => {
        let resolvePending: ((value: LazyDirectoryTreeLoadResult) => void) | undefined;
        let requests = 0;
        const getCachedEntries = () => null;
        const loadDirectoryEntries = async (): Promise<LazyDirectoryTreeLoadResult> => {
            requests += 1;
            if (requests === 2) return await new Promise(resolve => { resolvePending = resolve; });
            return { ok: true, entries: [file('current.ts')] };
        };
        const hook = await renderHook(({ scopeKey }: { scopeKey: string }) => useLazyDirectoryTree({ scopeKey, enabled: true,
            rootDirectoryPath: '', getCachedEntries, loadDirectoryEntries }), { initialProps: { scopeKey: 'first' } });
        await act(async () => { hook.getCurrent().reconcilePaths(['old.ts']); });
        await hook.rerender({ scopeKey: 'second' });
        await act(async () => { resolvePending!({ ok: true, entries: [file('wrong-workspace.ts')] }); });
        expect(hook.getCurrent().nodes.map(node => node.path)).toEqual(['current.ts']);
    });

    async function waitForNodePaths(api: { nodes: Array<{ path: string }> }, expectedPaths: readonly string[]) {
        await vi.waitFor(() => {
            expect(api.nodes.map((node) => node.path)).toEqual(expectedPaths);
        });
    }

    it('hydrates cached root entries and loads children lazily on expand', async () => {
        const getCachedEntries = vi.fn((directoryPath: string) => {
            if (directoryPath === '') {
                return [{ name: 'src', path: 'src', type: 'directory' as const }];
            }
            return null;
        });

        const loadDirectoryEntries = vi.fn(async (directoryPath: string) => {
            if (directoryPath === '') {
                return {
                    ok: true as const,
                    entries: [{ name: 'src', path: 'src', type: 'directory' as const }],
                };
            }
            return {
                ok: true as const,
                entries: [{ name: 'index.ts', path: 'src/index.ts', type: 'file' as const }],
            };
        });

        const { useLazyDirectoryTree } = await import('./useLazyDirectoryTree');

        let api: any = null;

        function Test() {
            const [expandedPaths, setExpandedPaths] = React.useState<string[]>([]);
            api = useLazyDirectoryTree({
                scopeKey: 'scope-1',
                enabled: true,
                rootDirectoryPath: '',
                expandedPaths,
                onExpandedPathsChange: setExpandedPaths,
                getCachedEntries,
                loadDirectoryEntries,
            });
            return null;
        }

        await renderScreen(<Test />);

        expect(api.nodes.map((node: any) => node.path)).toEqual(['src']);

        await act(async () => {
            await api.toggleDirectory('src');
        });

        await waitForNodePaths(api, ['src', 'src/index.ts']);

        expect(loadDirectoryEntries).toHaveBeenCalledWith('', expect.any(AbortSignal), undefined);
        expect(loadDirectoryEntries).toHaveBeenCalledWith('src', expect.any(AbortSignal), undefined);
    });

    it('preserves absolute root directory paths so machine root rows can expand', async () => {
        const getCachedEntries = vi.fn((directoryPath: string) => {
            if (directoryPath === '') {
                return [{ name: '/', path: '/', type: 'directory' as const }];
            }
            return null;
        });

        const loadDirectoryEntries = vi.fn(async (directoryPath: string) => {
            if (directoryPath === '') {
                return {
                    ok: true as const,
                    entries: [{ name: '/', path: '/', type: 'directory' as const }],
                };
            }
            if (directoryPath === '/') {
                return {
                    ok: true as const,
                    entries: [{ name: 'Users', path: '/Users', type: 'directory' as const }],
                };
            }
            return { ok: true as const, entries: [] };
        });

        const { useLazyDirectoryTree } = await import('./useLazyDirectoryTree');

        let api: any = null;

        function Test() {
            const [expandedPaths, setExpandedPaths] = React.useState<string[]>([]);
            api = useLazyDirectoryTree({
                scopeKey: 'machine-root-scope',
                enabled: true,
                rootDirectoryPath: '',
                expandedPaths,
                onExpandedPathsChange: setExpandedPaths,
                getCachedEntries,
                loadDirectoryEntries,
            });
            return null;
        }

        await renderScreen(<Test />);

        await act(async () => {
            await api.toggleDirectory('/');
        });

        await waitForNodePaths(api, ['/', '/Users']);

        expect(loadDirectoryEntries).toHaveBeenCalledWith('/', expect.any(AbortSignal), undefined);
    });

    it('renders nested absolute child directories after expanding them', async () => {
        const getCachedEntries = vi.fn(() => null);

        const loadDirectoryEntries = vi.fn(async (directoryPath: string) => {
            if (directoryPath === '') {
                return {
                    ok: true as const,
                    entries: [{ name: '/', path: '/', type: 'directory' as const }],
                };
            }
            if (directoryPath === '/') {
                return {
                    ok: true as const,
                    entries: [{ name: 'Users', path: '/Users', type: 'directory' as const }],
                };
            }
            if (directoryPath === '/Users') {
                return {
                    ok: true as const,
                    entries: [{ name: 'leeroy', path: '/Users/leeroy', type: 'directory' as const }],
                };
            }
            return { ok: true as const, entries: [] };
        });

        const { useLazyDirectoryTree } = await import('./useLazyDirectoryTree');

        let api: any = null;

        function Test() {
            const [expandedPaths, setExpandedPaths] = React.useState<string[]>([]);
            api = useLazyDirectoryTree({
                scopeKey: 'machine-nested-scope',
                enabled: true,
                rootDirectoryPath: '',
                expandedPaths,
                onExpandedPathsChange: setExpandedPaths,
                getCachedEntries,
                loadDirectoryEntries,
            });
            return null;
        }

        await renderScreen(<Test />);

        await act(async () => {
            await api.toggleDirectory('/');
        });

        await waitForNodePaths(api, ['/', '/Users']);

        await act(async () => {
            await api.toggleDirectory('/Users');
        });

        await waitForNodePaths(api, ['/', '/Users', '/Users/leeroy']);

        expect(loadDirectoryEntries).toHaveBeenCalledWith('/Users', expect.any(AbortSignal), undefined);
    });

    it('shows the incomplete listing notice before a capped directory’s children', async () => {
        const getCachedEntries = vi.fn(() => null);

        const loadDirectoryEntries = vi.fn(async (directoryPath: string) => {
            if (directoryPath === '') {
                return {
                    ok: true as const,
                    entries: [{ name: '/', path: '/', type: 'directory' as const }],
                };
            }
            if (directoryPath === '/') {
                return {
                    ok: true as const,
                    entries: [{ name: 'Users', path: '/Users', type: 'directory' as const }],
                    truncated: true,
                };
            }
            return { ok: true as const, entries: [] };
        });

        const { useLazyDirectoryTree } = await import('./useLazyDirectoryTree');

        let api: any = null;

        function Test() {
            const [expandedPaths, setExpandedPaths] = React.useState<string[]>([]);
            api = useLazyDirectoryTree({
                scopeKey: 'machine-truncated-scope',
                enabled: true,
                rootDirectoryPath: '',
                expandedPaths,
                onExpandedPathsChange: setExpandedPaths,
                getCachedEntries,
                loadDirectoryEntries,
            });
            return null;
        }

        await renderScreen(<Test />);

        await act(async () => {
            await api.toggleDirectory('/');
        });

        await vi.waitFor(() => {
            expect(api.nodes.map((node: any) => ({ type: node.type, path: node.path, count: node.entryCount }))).toEqual([
                { type: 'directory', path: '/', count: undefined },
                { type: 'info', path: '/#truncated', count: 1 },
                { type: 'directory', path: '/Users', count: undefined },
            ]);
        });

    });

    it('reuses unchanged node objects when expanding a descendant directory', async () => {
        const getCachedEntries = vi.fn(() => null);

        const loadDirectoryEntries = vi.fn(async (directoryPath: string) => {
            if (directoryPath === '') {
                return {
                    ok: true as const,
                    entries: [{ name: '/', path: '/', type: 'directory' as const }],
                };
            }
            if (directoryPath === '/') {
                return {
                    ok: true as const,
                    entries: [{ name: 'Users', path: '/Users', type: 'directory' as const }],
                };
            }
            if (directoryPath === '/Users') {
                return {
                    ok: true as const,
                    entries: [{ name: 'leeroy', path: '/Users/leeroy', type: 'directory' as const }],
                };
            }
            return { ok: true as const, entries: [] };
        });

        const { useLazyDirectoryTree } = await import('./useLazyDirectoryTree');

        let api: any = null;

        function Test() {
            const [expandedPaths, setExpandedPaths] = React.useState<string[]>([]);
            api = useLazyDirectoryTree({
                scopeKey: 'machine-reference-stability-scope',
                enabled: true,
                rootDirectoryPath: '',
                expandedPaths,
                onExpandedPathsChange: setExpandedPaths,
                getCachedEntries,
                loadDirectoryEntries,
            });
            return null;
        }

        await renderScreen(<Test />);

        await act(async () => {
            await api.toggleDirectory('/');
        });

        await waitForNodePaths(api, ['/', '/Users']);
        const rootNodeBeforeExpand = api.nodes.find((node: any) => node.path === '/');
        expect(rootNodeBeforeExpand).toBeTruthy();

        await act(async () => {
            await api.toggleDirectory('/Users');
        });

        await waitForNodePaths(api, ['/', '/Users', '/Users/leeroy']);

        expect(api.nodes.find((node: any) => node.path === '/')).toBe(rootNodeBeforeExpand);
    });
});
