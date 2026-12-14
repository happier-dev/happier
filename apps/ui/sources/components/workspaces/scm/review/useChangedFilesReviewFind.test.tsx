import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderHook, flushHookEffects } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import { createChangedFilesReviewDiffStateSource } from './ChangedFilesReviewDiffStore';
import { createChangedFilesReviewFind } from './useChangedFilesReviewFind';
import { useChangedFilesReviewDiffLoading } from './useChangedFilesReviewDiffLoading';
import type { ScmFileStatus } from '@/scm/scmStatusFiles';

const patch = ['@@ -1,11 +1,11 @@', ...Array.from({ length: 10 }, (_, i) => ` context ${i}`), '-old', '+new'].join('\n');
const paths = ['a.ts', 'unloaded.ts', 'image.png', 'failed.ts'];

describe('review Find', () => {
    it('keeps the current occurrence on equal refresh and clamps its index when it disappears', () => {
        const source = createChangedFilesReviewDiffStateSource();
        const diff = '@@ -1,3 +1,3 @@\n needle one\n needle two\n needle three';
        source.setDiffState('a.ts', { status: 'loaded', diff, error: null });
        const model = createChangedFilesReviewFind();
        const reveal = vi.fn();
        const dispose = model.connect({ paths: ['a.ts'], diffStateSource: source, reveal });
        model.open(); model.setQuery('needle'); model.setOptions({ matchCase: true, regex: false });
        model.step(1); model.step(1);
        const selected = model.getFileSnapshot('a.ts');
        reveal.mockClear();
        source.setDiffState('a.ts', { status: 'loaded', diff, error: null });
        expect(model.getFileSnapshot('a.ts')).toBe(selected);
        expect(reveal).not.toHaveBeenCalled();
        source.setDiffState('a.ts', { status: 'loaded', diff: diff.replace(' needle three', ' absent'), error: null });
        expect(model.getSnapshot()).toMatchObject({ open: true, query: 'needle', options: { matchCase: true, regex: false },
            status: { current: 2, total: 2 } });
        expect([...model.getFileSnapshot('a.ts').ranges.values()].flat().filter(range => range.current)).toHaveLength(1);
        dispose();
    });
    it('keeps pending, unreadable and mismatched revision context out of complete-empty results', () => {
        const source = createChangedFilesReviewDiffStateSource();
        const model = createChangedFilesReviewFind();
        const disconnect = model.connect({ paths: ['a.ts'], diffStateSource: source, reveal() {} });
        source.setDiffState('a.ts', { status: 'loaded', diff: patch, error: null, context: { status: 'loading' } });
        model.open(); model.setQuery('absent');
        expect(model.status.kind).toBe('searching');
        source.setDiffState('a.ts', { status: 'loaded', diff: patch, error: null, context: { status: 'unavailable' } });
        expect(model.status).toMatchObject({ kind: 'results', total: 0, coverage: 'partialErrors' });
        source.setDiffState('a.ts', { status: 'loaded', diff: patch, error: null, context: { status: 'loaded', baseText: 'another revision\n' } });
        expect(model.status).toMatchObject({ kind: 'results', total: 0, coverage: 'partialErrors' });
        disconnect();
    });
    it('searches omitted context from the compared revision without changing hunk identities', () => {
        const baseText = Array.from({ length: 160 }, (_, index) => `coast ${index === 47 || index === 111 ? 'hidden cedar' : index}`).join('\n') + '\n';
        const diff = '@@ -5,3 +5,3 @@\n coast 4\n-coast 5\n+changed 5\n coast 6\n@@ -154,3 +154,3 @@\n coast 153\n-coast 154\n+changed 154\n coast 155\n';
        const source = createChangedFilesReviewDiffStateSource();
        source.setDiffState('coast.ts', { status: 'loaded', diff, error: null, ...{ context: { status: 'loaded', baseText } } });
        const model = createChangedFilesReviewFind();
        const reveal = vi.fn();
        const disconnect = model.connect({ paths: ['coast.ts'], diffStateSource: source, reveal,
            ...{ intraLineDiff: { enabled: true, maxLines: 100, maxLineLength: 100, maxPairs: 10 } } });
        model.open(); model.setQuery('hidden cedar');
        expect(model.status).toMatchObject({ kind: 'results', total: 2, current: 1, coverage: 'complete' });
        const first = reveal.mock.lastCall?.[0];
        model.step(1);
        expect(reveal.mock.lastCall?.[0]).not.toEqual(first);
        expect(model.getFileSnapshot('coast.ts').count).toBe(2);
        model.setQuery('changed');
        expect([...model.getFileSnapshot('coast.ts').ranges.keys()]).toEqual(['a:3', 'a:8']);
        expect(model.getFileSnapshot('coast.ts').lines?.find(line => line.id === 'a:3')?.renderIntraLineDiffSegments).toBeTruthy();
        model.setQuery('coast 0');
        expect(model.status).toMatchObject({ total: 1, coverage: 'complete' });
        model.setQuery('coast 159');
        expect(model.status).toMatchObject({ total: 1, coverage: 'complete' });
        model.close();
        expect(model.getFileSnapshot('coast.ts')).not.toHaveProperty('lines');
        disconnect();
    });

    it('keeps snapshot-declared binary files partial even without a known extension or binary patch marker', () => {
        const source = createChangedFilesReviewDiffStateSource();
        source.setDiffState('binary.asset', { status: 'loaded', diff: '', error: null });
        const model = createChangedFilesReviewFind();
        const dispose = model.connect({ paths: ['binary.asset'], binaryPaths: new Set(['binary.asset']), diffStateSource: source, reveal: vi.fn() });
        model.open(); model.setQuery('needle');
        expect(model.status).toMatchObject({ kind: 'results', total: 0, coverage: 'partialErrors' });
        dispose();
    });

    it('uses the real loader for unopened files, searches folded text and reports binary/error coverage', async () => {
        const files: ScmFileStatus[] = paths.map((fullPath) => ({ fullPath, filePath: '', fileName: fullPath,
            status: 'modified', isIncluded: false, linesAdded: 1, linesRemoved: 1 }));
        const reveal = vi.fn();
        const fetchUnifiedDiffForPath = vi.fn(async ({ path }: { path: string }) => path === 'failed.ts'
            ? { success: false as const, error: 'unreadable' }
            : { success: true as const, diff: path === 'image.png' ? '' : patch });
        const { getCurrent } = await renderHook(() => {
            const [model] = React.useState(() => createChangedFilesReviewFind());
            const open = React.useSyncExternalStore(model.subscribe, () => model.getSnapshot().open);
            const { diffStateSource } = useChangedFilesReviewDiffLoading({ sessionId: 's', isRepo: true,
                reviewFiles: files, diffArea: 'both', requestedPaths: open ? paths : ['a.ts'],
                tooLarge: true, selectedPath: '', normalizeError: String, fallbackError: 'unreadable',
                fetchUnifiedDiffForPath });
            React.useEffect(() => model.connect({ paths, diffStateSource, reveal }), [model, diffStateSource]);
            return { model, diffStateSource };
        });
        expect(getCurrent().diffStateSource.getDiffState('unloaded.ts').status).toBe('idle');
        await act(() => { getCurrent().model.open(); getCurrent().model.setQuery('context 5'); });
        await flushHookEffects();
        const model = getCurrent().model;
        expect(model.status).toMatchObject({ kind: 'results', total: 2, current: 1, files: 2, coverage: 'partialErrors' });
        expect(model.getFileSnapshot('unloaded.ts').count).toBe(1);
        await act(() => { model.step(1); });
        expect(reveal).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: 'unloaded.ts' }));
        expect([...model.getFileSnapshot('unloaded.ts').ranges.values()].flat()).toEqual([{ start: 0, end: 9, current: true }]);
        await act(() => { model.close(); });
        expect(model.getFileSnapshot('unloaded.ts').ranges.size).toBe(0);
    });

    it('preserves the current match during later loads and emits only changed file decorations', () => {
        const source = createChangedFilesReviewDiffStateSource();
        source.setDiffState('a.ts', { status: 'loaded', diff: patch, error: null });
        const model = createChangedFilesReviewFind();
        const reveal = vi.fn();
        const dispose = model.connect({ paths: ['a.ts', 'b.ts'], diffStateSource: source, reveal });
        model.open(); model.setQuery('context 5');
        expect(model.status).toMatchObject({ kind: 'searching', total: 1 });
        const previous = model.getFileSnapshot('a.ts');
        const listener = vi.fn();
        model.subscribeFile('a.ts', listener);
        source.setDiffState('b.ts', { status: 'loaded', diff: patch, error: null });
        expect(model.status).toMatchObject({ kind: 'results', total: 2, current: 1, coverage: 'complete' });
        expect(model.getFileSnapshot('a.ts')).toBe(previous);
        expect(listener).not.toHaveBeenCalled();
        model.setOptions({ matchCase: false, regex: true }); model.setQuery('[');
        expect(model.status.kind).toBe('invalidPattern');
        expect(model.getFileSnapshot('a.ts').ranges.size).toBe(0);
        expect(reveal).toHaveBeenLastCalledWith(null);
        dispose();
    });

    it('updates incrementally in O(N) as diffs stream in and steps matches in O(1) without rescanning every file', () => {
        const FILE_COUNT = 200;
        const manyPaths = Array.from({ length: FILE_COUNT }, (_, i) => `src/file-${i}.ts`);
        const source = createChangedFilesReviewDiffStateSource();
        const getDiffStateSpy = vi.spyOn(source, 'getDiffState');
        const model = createChangedFilesReviewFind();
        const reveal = vi.fn();
        const dispose = model.connect({ paths: manyPaths, diffStateSource: source, reveal });
        model.open();
        model.setQuery('needle');
        getDiffStateSpy.mockClear();

        for (let i = 0; i < FILE_COUNT; i += 1) {
            const diff = `@@ -1,2 +1,2 @@\n-old ${i}\n+needle ${i}\n`;
            source.setDiffState(manyPaths[i]!, { status: 'loaded', diff, error: null });
        }

        // Incremental per-path updates should read only the changed file per arrival (~200), not O(N^2) (~40,000).
        expect(getDiffStateSpy.mock.calls.length).toBeLessThanOrEqual(FILE_COUNT * 2);
        expect(model.status).toMatchObject({ kind: 'results', total: FILE_COUNT, current: 1, files: FILE_COUNT, coverage: 'complete' });

        // Stepping through 20 matches should not re-read any diff states at all.
        getDiffStateSpy.mockClear();
        for (let i = 0; i < 20; i += 1) {
            model.step(1);
        }
        expect(getDiffStateSpy).toHaveBeenCalledTimes(0);
        expect(model.status).toMatchObject({ kind: 'results', total: FILE_COUNT, current: 21, files: FILE_COUNT, coverage: 'complete' });
        dispose();
    });
});
