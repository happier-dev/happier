import * as React from 'react';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import type { ScmFileStatus } from '@/scm/scmStatusFiles';
import { useChangedFilesReviewDiffLoading } from './useChangedFilesReviewDiffLoading';
import { useCapturedFileByPath } from '@/components/sessions/files/comparison/useCapturedFileByPath';
import { createChangedFilesReviewFind } from './useChangedFilesReviewFind';
import { useChangedFilesReviewPrefetch } from './useChangedFilesReviewPrefetch';
import { buildChangedFilesReviewRows } from './buildChangedFilesReviewRows';
import { resolveReviewDiffDemandPaths } from './resolveReviewPrefetchWindow';
import { fetchWorkspaceUnifiedDiffForPath } from '@/scm/diff/fetchWorkspaceUnifiedDiffForPath';
import { ScmComparisonFileSchema } from '@happier-dev/protocol/scm';
import type { FindStatus } from '@happier-dev/plugin-ui/presentation';

const scm = vi.hoisted(() => ({ read: vi.fn(), diff: vi.fn() }));
// The exact-Machine SCM transport is external; revision validation, loader,
// parser and Find all remain real beneath it.
vi.mock('@/sync/ops/scm/machineScm', () => ({
    machineScmFileRead: (...args: unknown[]) => scm.read(...args),
    machineScmDiffFile: (...args: unknown[]) => scm.diff(...args),
}));
await import('@/scm/files/fetchWorkspaceFileAtRevision');
afterEach(() => { standardCleanup(); vi.clearAllMocks(); });

const baseText = Array.from({ length: 30 }, (_, i) => `coast ${i === 15 ? 'hidden cedar' : i}`).join('\n') + '\n';
const diff = '@@ -2,3 +2,3 @@\n coast 1\n-coast 2\n+changed 2\n coast 3\n@@ -27,3 +27,3 @@\n coast 26\n-coast 27\n+changed 27\n coast 28\n';
const files: ScmFileStatus[] = [{ fullPath: 'coast.ts', fileName: 'coast.ts', filePath: '', status: 'modified',
    isIncluded: false, linesAdded: 2, linesRemoved: 2 }];
const renamedFiles: ScmFileStatus[] = [{ ...files[0]!, status: 'renamed', oldPath: 'old-coast.ts' }];
const workspaceScope = { serverId: 'home-a', machineId: 'machine-a', rootPath: '/coast' };
const fetchDiff: NonNullable<Parameters<typeof useChangedFilesReviewDiffLoading>[0]['fetchUnifiedDiffForPath']> =
    input => fetchWorkspaceUnifiedDiffForPath({ ...input, scope: workspaceScope });
const capturedFile = ScmComparisonFileSchema.parse({ path: 'coast.ts', previousPath: 'old-coast.ts', changeKind: 'renamed',
    beforeBlobId: 'fixed-before-blob', binary: false, generated: false, lockfile: false,
    evidence: { state: 'available', unifiedDiff: diff }, occurrences: [] });
const capturedFiles = [capturedFile];
const capturedDiffs = new Map([['coast.ts', diff]]);

describe('review Find context loading', () => {
    it.each([' coast.ts', 'coast.ts '])('loads and finds the literal path %j beside its sibling', async literalPath => {
        const sibling = 'coast.ts';
        const paths = [literalPath, sibling];
        const reviewFiles = paths.map(fullPath => ({ ...files[0]!, fullPath, fileName: fullPath }));
        const rows = buildChangedFilesReviewRows({ sections: [{ key: 'pending', title: 'Changes', files: reviewFiles }] });
        const literalPatch = diff.replace('+changed 2', '+literal 2');
        scm.diff.mockImplementation(async (_machine, request: { path: string }) =>
            ({ success: true, diff: request.path === literalPath ? literalPatch : diff }));
        scm.read.mockImplementation(async (_machine, request: { path: string }) => {
            const bytes = Buffer.from(request.path === literalPath ? baseText : baseText.replace('hidden cedar', 'hidden maple'));
            return { success: true, contentBase64: bytes.toString('base64'), sizeBytes: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex') };
        });
        const reveal = vi.fn();
        const hook = await renderHook(({ expanded, findOpen }: { expanded: boolean; findOpen: boolean }) => {
            const expandedKeys = new Set(expanded ? paths : [literalPath]);
            const prefetch = useChangedFilesReviewPrefetch({
                sessionId: '', snapshotSignature: null, diffArea: 'pending', rows, reviewFiles,
                isCollapsed: path => !expandedKeys.has(path), normalizeError: String, fallbackError: 'unavailable',
            });
            const requestedPaths = resolveReviewDiffDemandPaths({
                findOpen, allKeys: paths, expandedKeys, requestedPaths: prefetch.requestedPaths,
            });
            const loading = useChangedFilesReviewDiffLoading({
                sessionId: '', isRepo: true, reviewFiles, diffArea: 'pending', requestedPaths,
                selectedPath: '', tooLarge: false, normalizeError: String, fallbackError: 'unavailable',
                fetchUnifiedDiffForPath: fetchDiff, workspaceScope, findContext: findOpen,
            });
            const [find] = React.useState(createChangedFilesReviewFind);
            React.useEffect(() => find.connect({ paths, diffStateSource: loading.diffStateSource, reveal }), [find, loading.diffStateSource]);
            return { ...loading, find, onViewableItemsChanged: prefetch.onViewableItemsChanged };
        }, { initialProps: { expanded: false, findOpen: false } });
        const read = (path: string) => hook.getCurrent().diffStateSource.getDiffState(path);

        expect(read(literalPath)).toMatchObject({ status: 'loaded', diff: literalPatch });
        expect(read(sibling).status).toBe('idle');
        await hook.rerender({ expanded: true, findOpen: false });
        await act(() => hook.getCurrent().onViewableItemsChanged({ viewableItems: [{ index: 1 }, { index: 2 }] }));
        expect(read(literalPath).diff).toBe(literalPatch);
        expect(read(sibling)).toMatchObject({ status: 'loaded', diff });

        await hook.rerender({ expanded: true, findOpen: true });
        await act(() => { hook.getCurrent().find.open(); hook.getCurrent().find.setQuery('hidden cedar'); });
        await vi.waitFor(() => {
            expect(read(literalPath).context?.status).toBe('loaded');
            expect(read(sibling).context?.status).toBe('loaded');
            expect(hook.getCurrent().find.status).toMatchObject({ kind: 'results', total: 1, coverage: 'complete' });
        });
        expect(reveal.mock.lastCall?.[0]).toMatchObject({ filePath: literalPath });
    });

    it.each([false, true])('preserves a loaded Find corpus while revalidating a snapshot (changed patch=%s)', async (changedPatch) => {
        scm.diff.mockResolvedValue({ success: true, diff });
        const bytes = Buffer.from(baseText);
        scm.read.mockResolvedValue({ success: true, contentBase64: bytes.toString('base64'), sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex') });
        const reveal = vi.fn();
        let signature = `refresh-${changedPatch}-first`;
        const hook = await renderHook(() => {
            const loading = useChangedFilesReviewDiffLoading({ sessionId: '', isRepo: true, reviewFiles: files,
                diffArea: 'pending', selectedPath: 'coast.ts', tooLarge: false, normalizeError: String, fallbackError: 'unavailable',
                fetchUnifiedDiffForPath: fetchDiff, workspaceScope, findContext: true, snapshotSignature: signature });
            const [find] = React.useState(createChangedFilesReviewFind);
            React.useEffect(() => find.connect({ paths: ['coast.ts'], diffStateSource: loading.diffStateSource, reveal }), [find, loading.diffStateSource]);
            return { ...loading, find };
        });
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(hook.getCurrent().diffStateSource.getDiffState('coast.ts').context?.status).toBe('loaded');
        });
        await act(() => { hook.getCurrent().find.open(); hook.getCurrent().find.setQuery('hidden cedar'); });
        const corpus = hook.getCurrent().find.getFileSnapshot('coast.ts');
        const duringRefresh: FindStatus[] = [];
        const unsubscribe = hook.getCurrent().find.subscribe(() => duringRefresh.push(hook.getCurrent().find.status));
        reveal.mockClear(); scm.read.mockClear();
        const rereading = createDeferred<unknown>();
        scm.read.mockReturnValue(rereading.promise);
        if (changedPatch) scm.diff.mockResolvedValue({ success: true, diff: diff.replace('+changed 2', '+updated 2') });
        signature = `refresh-${changedPatch}-second`;
        await hook.rerender();
        await flushHookEffects();
        expect(hook.getCurrent().find.getFileSnapshot('coast.ts')).toBe(corpus);
        expect(duringRefresh.every(status => 'total' in status && status.total === 1)).toBe(true);
        expect(reveal).not.toHaveBeenCalled();
        await act(async () => rereading.resolve({ success: true, contentBase64: bytes.toString('base64'), sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex') }));
        await flushHookEffects();
        if (!changedPatch) expect(hook.getCurrent().find.getFileSnapshot('coast.ts')).toBe(corpus);
        expect(hook.getCurrent().diffStateSource.getDiffState('coast.ts').diff).toBe(changedPatch ? diff.replace('+changed 2', '+updated 2') : diff);
        expect(hook.getCurrent().find.status).toMatchObject({ current: 1, total: 1 });
        expect(reveal).not.toHaveBeenCalled();
        const changed = Buffer.from(baseText.replace('coast 16', 'hidden cedar again'));
        scm.read.mockResolvedValue({ success: true, contentBase64: changed.toString('base64'), sizeBytes: changed.length,
            sha256: createHash('sha256').update(changed).digest('hex') });
        signature = `refresh-${changedPatch}-third`;
        await hook.rerender();
        await flushHookEffects();
        expect(hook.getCurrent().find.getSnapshot()).toMatchObject({ open: true, query: 'hidden cedar',
            status: { kind: 'results', current: 1, total: 2, coverage: 'complete' } });
        expect(reveal).not.toHaveBeenCalled();
        unsubscribe();
    });
    it.each(['workspace', 'workspace-rename', 'workspace-pending-rename', 'captured'] as const)('reads the %s revision on Find demand through the real loader and matcher', async (kind) => {
        scm.diff.mockResolvedValue({ success: true, diff });
        const reading = createDeferred<unknown>();
        scm.read.mockReturnValue(reading.promise);
        let open = false;
        const hook = await renderHook(() => {
            const capturedFileByPath = useCapturedFileByPath(null, undefined, kind === 'captured' ? capturedFiles : undefined);
            const loading = useChangedFilesReviewDiffLoading({ sessionId: '', isRepo: true,
                reviewFiles: kind === 'workspace-rename' || kind === 'workspace-pending-rename' ? renamedFiles : files,
                diffArea: kind === 'workspace-rename' ? 'both' : 'pending', selectedPath: 'coast.ts', tooLarge: false, normalizeError: String, fallbackError: 'unavailable',
                fetchUnifiedDiffForPath: fetchDiff,
                workspaceScope, findContext: open,
                ...(kind === 'captured' ? { capturedFileByPath, providerDiffByPath: capturedDiffs } : {}) });
            const [find] = React.useState(createChangedFilesReviewFind);
            React.useEffect(() => find.connect({ paths: ['coast.ts'], diffStateSource: loading.diffStateSource, reveal() {} }), [find, loading.diffStateSource]);
            return { ...loading, find };
        });
        await flushHookEffects();
        expect(scm.read).not.toHaveBeenCalled();
        open = true;
        await hook.rerender();
        await act(() => { hook.getCurrent().find.open(); hook.getCurrent().find.setQuery('hidden cedar'); });
        await flushHookEffects();
        expect(hook.getCurrent().find.status).toMatchObject({ kind: 'searching' });
        const bytes = Buffer.from(baseText);
        await act(async () => reading.resolve({ success: true, contentBase64: bytes.toString('base64'), sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex') }));
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(hook.getCurrent().find.status).toMatchObject({ kind: 'results', current: 1, total: 1, coverage: 'complete' });
        });
        expect(scm.read).toHaveBeenCalledWith('machine-a', expect.objectContaining({ cwd: '/coast',
            path: kind === 'workspace-rename' || kind === 'captured' ? 'old-coast.ts' : 'coast.ts',
            selector: kind === 'captured' ? { blobId: 'fixed-before-blob' } : { side: 'before', area: kind === 'workspace-rename' ? 'both' : 'pending' } }),
            expect.objectContaining({ serverId: 'home-a' }));
        if (kind === 'workspace-rename' || kind === 'workspace-pending-rename') expect(scm.diff).toHaveBeenCalledWith('machine-a', expect.objectContaining({
            renamed: { path: 'coast.ts', previousPath: 'old-coast.ts' }, area: kind === 'workspace-rename' ? 'both' : 'pending',
        }), expect.objectContaining({ serverId: 'home-a' }));
        open = false;
        await hook.rerender();
        expect(hook.getCurrent().diffStateSource.getDiffState('coast.ts')).not.toHaveProperty('context');
    });

    it.each([
        { diffArea: 'pending', status: 'added', hasIncludedDelta: true, needsRevision: true },
        { diffArea: 'included', status: 'added', hasIncludedDelta: true, needsRevision: false },
        { diffArea: 'pending', status: 'untracked', hasIncludedDelta: false, needsRevision: false },
    ] as const)('finds an unchanged line for $status in $diffArea', async ({ diffArea, status, hasIncludedDelta, needsRevision }) => {
        const afterText = baseText.replace('coast 27', 'changed 27');
        const addition = '@@ -0,0 +1,30 @@\n' + afterText.trimEnd().split('\n').map(line => '+' + line).join('\n') + '\n';
        const pending = '@@ -25,6 +25,6 @@\n coast 24\n coast 25\n coast 26\n-coast 27\n+changed 27\n coast 28\n coast 29\n';
        scm.diff.mockResolvedValue({ success: true, diff: needsRevision ? pending : addition });
        const bytes = Buffer.from(baseText);
        scm.read.mockResolvedValue({ success: true, contentBase64: bytes.toString('base64'), sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex') });
        const reviewFiles: ScmFileStatus[] = [{ ...files[0]!, status, hasIncludedDelta }];
        const hook = await renderHook(() => {
            const loading = useChangedFilesReviewDiffLoading({ sessionId: '', isRepo: true, reviewFiles,
                diffArea, selectedPath: 'coast.ts', tooLarge: false, normalizeError: String, fallbackError: 'unavailable',
                fetchUnifiedDiffForPath: fetchDiff, workspaceScope, findContext: true });
            const [find] = React.useState(createChangedFilesReviewFind);
            React.useEffect(() => find.connect({ paths: ['coast.ts'], diffStateSource: loading.diffStateSource, reveal() {} }), [find, loading.diffStateSource]);
            return find;
        });
        await act(() => { hook.getCurrent().open(); hook.getCurrent().setQuery('hidden cedar'); });
        await vi.waitFor(() => {
            expect(hook.getCurrent().status).toMatchObject({ kind: 'results', current: 1, total: 1, coverage: 'complete' });
        });
        if (needsRevision) {
            expect(scm.read).toHaveBeenCalledExactlyOnceWith('machine-a', expect.objectContaining({
                cwd: '/coast', path: 'coast.ts', selector: { side: 'before', area: 'pending' },
            }), expect.objectContaining({ serverId: 'home-a' }));
        } else {
            expect(scm.read).not.toHaveBeenCalled();
        }
    });

    it.each([2, 20])('indexes %s captured paths once across Find close and reopen', async (count) => {
        let pathReads = 0;
        const paths = Array.from({ length: count }, (_, index) => `file-${index}.ts`);
        const patchByPath = new Map(paths.map(path => [path, diff]));
        const reviewFiles = paths.map(fullPath => ({ ...files[0]!, fullPath }));
        const comparisonFiles = paths.map(path => ({ ...capturedFile, get path() { pathReads++; return path; } }));
        const bytes = Buffer.from(baseText);
        scm.read.mockResolvedValue({ success: true, contentBase64: bytes.toString('base64'), sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex') });
        const hook = await renderHook((open: boolean) => useChangedFilesReviewDiffLoading({
            sessionId: '', isRepo: true, reviewFiles, diffArea: 'pending', selectedPath: '', requestedPaths: paths,
            tooLarge: false, normalizeError: String, fallbackError: 'unavailable', workspaceScope, findContext: open,
            capturedFileByPath: useCapturedFileByPath(null, undefined, comparisonFiles), providerDiffByPath: patchByPath,
        }), { initialProps: true });
        try {
            const expectLoaded = () => vi.waitFor(() => {
                const state = hook.getCurrent().diffStateSource;
                for (const path of paths) expect(state.getDiffState(path)).toMatchObject({
                    diff, context: { status: 'loaded', baseText },
                });
            });
            await expectLoaded();
            const firstPathReads = pathReads;
            const onSnapshot = vi.fn();
            const unsubscribe = hook.getCurrent().diffStateSource.subscribeAll(onSnapshot);
            await hook.rerender(false);
            unsubscribe();
            await hook.rerender(true);
            await expectLoaded();
            expect(scm.read).toHaveBeenCalledTimes(2 * count);
            expect(scm.diff).not.toHaveBeenCalled();
            expect({ firstPathReads, pathReads, closePublications: onSnapshot.mock.calls.length })
                .toEqual({ firstPathReads: count, pathReads: count, closePublications: 1 });
        } finally { await hook.unmount(); }
    });

    it('keeps an admitted patch read alive when Find closes', async () => {
        const patch = createDeferred<unknown>();
        scm.diff.mockReturnValue(patch.promise);
        let open = true;
        const hook = await renderHook(() => useChangedFilesReviewDiffLoading({ sessionId: '', isRepo: true, reviewFiles: files,
            diffArea: 'pending', selectedPath: 'coast.ts', tooLarge: false, normalizeError: String, fallbackError: 'unavailable',
            fetchUnifiedDiffForPath: fetchDiff, workspaceScope, findContext: open }));
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(scm.diff).toHaveBeenCalled();
        });
        open = false;
        await hook.rerender();
        await act(async () => { patch.resolve({ success: true, diff }); });
        await vi.waitFor(() => expect(hook.getCurrent().diffStateSource.getDiffState('coast.ts'))
            .toMatchObject({ status: 'loaded', diff }));
    });

    it('keeps a refreshed patch when Find closes during its revision read', async () => {
        const bytes = Buffer.from(baseText);
        scm.diff.mockResolvedValue({ success: true, diff });
        scm.read.mockResolvedValue({ success: true, contentBase64: bytes.toString('base64'), sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex') });
        let open = true;
        let signature = 'initial';
        const hook = await renderHook(() => useChangedFilesReviewDiffLoading({ sessionId: '', isRepo: true, reviewFiles: files,
            diffArea: 'pending', selectedPath: 'coast.ts', tooLarge: false, normalizeError: String, fallbackError: 'unavailable',
            fetchUnifiedDiffForPath: fetchDiff, workspaceScope, findContext: open, snapshotSignature: signature }));
        const getDiff = () => hook.getCurrent().diffStateSource.getDiffState('coast.ts');
        await vi.waitFor(() => expect(getDiff().context?.status).toBe('loaded'));

        const replacement = diff.replace('+changed 2', '+updated 2');
        const reading = createDeferred<unknown>();
        scm.diff.mockResolvedValue({ success: true, diff: replacement });
        scm.read.mockReturnValue(reading.promise);
        signature = 'updated';
        await hook.rerender();
        await vi.waitFor(() => expect(scm.read).toHaveBeenCalledTimes(2));
        expect(getDiff().diff).toBe(diff);

        open = false;
        await hook.rerender();
        await act(async () => reading.resolve({ success: false, errorCode: 'blob_unavailable' }));
        expect(getDiff()).toMatchObject({ status: 'loaded', diff: replacement });
        expect(getDiff()).not.toHaveProperty('context');
        expect(scm.diff).toHaveBeenCalledTimes(2);
    });

    it('retires an unfinished revision read when Find closes', async () => {
        scm.diff.mockResolvedValue({ success: true, diff });
        const reading = createDeferred<unknown>();
        scm.read.mockReturnValue(reading.promise);
        let open = true;
        const hook = await renderHook(() => useChangedFilesReviewDiffLoading({ sessionId: '', isRepo: true, reviewFiles: files,
            diffArea: 'pending', selectedPath: 'coast.ts', tooLarge: false, normalizeError: String, fallbackError: 'unavailable',
            fetchUnifiedDiffForPath: fetchDiff, workspaceScope, findContext: open }));
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(scm.read).toHaveBeenCalled();
        });
        const signal = scm.read.mock.lastCall?.[2].signal as AbortSignal;
        open = false;
        await hook.rerender();
        expect(signal.aborted).toBe(true);
        await act(async () => { reading.resolve({ success: false, errorCode: 'blob_unavailable' }); });
        await flushHookEffects();
        expect(hook.getCurrent().diffStateSource.getDiffState('coast.ts')).not.toHaveProperty('context');
    });
});
