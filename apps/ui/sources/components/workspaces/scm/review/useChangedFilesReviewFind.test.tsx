import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createDeferred, renderHook, flushHookEffects } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import { createChangedFilesReviewDiffStateSource } from './ChangedFilesReviewDiffStore';
import { createChangedFilesReviewFind } from './useChangedFilesReviewFind';
import { useChangedFilesReviewDiffLoading } from './useChangedFilesReviewDiffLoading';
import type { ScmFileStatus } from '@/scm/scmStatusFiles';

const patch = ['@@ -1,11 +1,11 @@', ...Array.from({ length: 10 }, (_, i) => ` context ${i}`), '-old', '+new'].join('\n');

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

    it('replaces a vanished match in the middle and steps back across an empty file', () => {
        const source = createChangedFilesReviewDiffStateSource();
        const paths = ['first.ts', 'empty.ts', 'middle.ts', 'last.ts'];
        for (const [path, text] of [['first.ts', 'needle first'], ['empty.ts', 'unrelated'],
            ['middle.ts', 'needle middle'], ['last.ts', 'needle last']] as const) {
            source.setDiffState(path, { status: 'loaded', diff: `@@ -1 +1 @@\n-old\n+${text}`, error: null });
        }
        const model = createChangedFilesReviewFind();
        const reveal = vi.fn();
        const dispose = model.connect({ paths, diffStateSource: source, reveal });
        model.open();
        model.setQuery('needle');
        model.step(1);
        expect(reveal).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: 'middle.ts' }));

        source.setDiffState('middle.ts', { status: 'loaded', diff: '@@ -1 +1 @@\n-old\n+replacement', error: null });
        expect(model.status).toMatchObject({ kind: 'results', current: 2, total: 2 });
        expect(reveal).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: 'last.ts' }));
        expect(model.getFileSnapshot('middle.ts').ranges.size).toBe(0);
        expect(model.getFileSnapshot('last.ts').targetLineId).toBeDefined();

        model.step(-1);
        expect(model.status).toMatchObject({ kind: 'results', current: 1, total: 2 });
        expect(reveal).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: 'first.ts' }));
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
        const paths = ['a.ts', 'image.png', 'failed.ts', 'other.ts', 'unloaded.ts'];
        const files: ScmFileStatus[] = paths.map((fullPath) => ({ fullPath, filePath: '', fileName: fullPath,
            status: 'modified', isIncluded: false, linesAdded: 1, linesRemoved: 1 }));
        const reveal = vi.fn();
        const noMatch = createDeferred<{ success: true; diff: string }>();
        const match = createDeferred<{ success: true; diff: string }>();
        const fetchUnifiedDiffForPath = async ({ path }: { path: string }) => {
            if (path === 'other.ts') return noMatch.promise;
            if (path === 'unloaded.ts') return match.promise;
            if (path === 'failed.ts') return { success: false as const, error: 'unreadable' };
            return { success: true as const, diff: path === 'image.png' ? '' : patch };
        };
        const { getCurrent } = await renderHook(() => {
            const [model] = React.useState(() => createChangedFilesReviewFind());
            const open = React.useSyncExternalStore(model.subscribe, () => model.getSnapshot().open);
            const { diffStateSource } = useChangedFilesReviewDiffLoading({ sessionId: 's', isRepo: true,
                reviewFiles: files, diffArea: 'both', requestedPaths: open ? paths : ['a.ts'],
                tooLarge: true, selectedPath: '', normalizeError: String, fallbackError: 'unreadable', maxConcurrency: 2,
                fetchUnifiedDiffForPath });
            React.useEffect(() => model.connect({ paths, diffStateSource, reveal }), [model, diffStateSource]);
            return { model, diffStateSource };
        });
        expect(getCurrent().diffStateSource.getDiffState('unloaded.ts').status).toBe('idle');
        await act(() => { getCurrent().model.open(); getCurrent().model.setQuery('context 5'); });
        const { model, diffStateSource } = getCurrent();
        await vi.waitFor(() => {
            expect(diffStateSource.getDiffState('failed.ts').status).toBe('error');
            expect(diffStateSource.getDiffState('other.ts').status).toBe('loading');
            expect(diffStateSource.getDiffState('unloaded.ts').status).toBe('loading');
            expect(model.status).toEqual({ kind: 'searching', total: 1, current: 1 });
        });
        const searching = model.getSnapshot();
        const onStatus = vi.fn();
        const unsubscribe = model.subscribe(onStatus);
        await act(async () => noMatch.resolve({ success: true, diff: '@@ -1 +1 @@\n-old\n+unrelated' }));
        await vi.waitFor(() => expect(diffStateSource.getDiffState('other.ts').status).toBe('loaded'));
        expect(diffStateSource.getDiffState('unloaded.ts').status).toBe('loading');
        expect.soft(model.getSnapshot()).toBe(searching);
        expect.soft(onStatus).not.toHaveBeenCalled();
        await act(async () => match.resolve({ success: true, diff: patch }));
        await flushHookEffects();
        unsubscribe();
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

    it('updates only the arriving file and publishes only changes to streamed Find status', () => {
        const fileCount = 200;
        const matchingPaths = Array.from({ length: fileCount }, (_, index) => `src/match-${index}.ts`);
        const otherPaths = Array.from({ length: fileCount }, (_, index) => `src/other-${index}.ts`);
        const lastPath = 'src/last.ts';
        let pathReads = 0;
        const orderedPaths = new Proxy([...matchingPaths, ...otherPaths, lastPath], {
            get(target, key, receiver) {
                if (typeof key === 'string' && /^\d+$/.test(key)) pathReads += 1;
                return Reflect.get(target, key, receiver);
            },
        });
        const diff = (text: string) => `@@ -1 +1 @@\n-old\n+${text}`;
        const source = createChangedFilesReviewDiffStateSource();
        const getDiffState = vi.spyOn(source, 'getDiffState');
        source.setDiffState(lastPath, { status: 'loaded', diff: diff('needle last'), error: null });
        const model = createChangedFilesReviewFind();
        const reveal = vi.fn();
        const dispose = model.connect({ paths: orderedPaths, diffStateSource: source, reveal });
        model.open();
        model.setQuery('needle');
        expect(model.status).toEqual({ kind: 'searching', total: 1, current: 1 });
        const waiting = model.getSnapshot();
        const activeFile = model.getFileSnapshot(lastPath);
        const onStatus = vi.fn();
        const unsubscribe = model.subscribe(onStatus);
        reveal.mockClear();
        getDiffState.mockClear();
        pathReads = 0;

        for (const path of otherPaths) {
            source.setDiffState(path, { status: 'loaded', diff: diff('absent'), error: null });
        }
        const unchangedPublications = onStatus.mock.calls.length;
        const keptStatus = model.getSnapshot() === waiting;
        // Earlier files arrive last and out of display order, so an append-only match list cannot pass.
        for (const path of matchingPaths.slice().reverse()) {
            source.setDiffState(path, { status: 'loaded', diff: diff('needle new'), error: null });
        }
        expect(model.status).toEqual({ kind: 'results', total: fileCount + 1, current: fileCount + 1,
            files: fileCount + 1, coverage: 'complete' });
        expect(model.getFileSnapshot(lastPath)).toBe(activeFile);
        expect(reveal).not.toHaveBeenCalled();
        expect.soft(pathReads, 'ordered path reads during streamed arrivals').toBeLessThanOrEqual(fileCount);
        expect({ unchangedPublications, keptStatus, changedPublications: onStatus.mock.calls.length - unchangedPublications,
            arrivedDiffReads: getDiffState.mock.calls.length }).toEqual({
            unchangedPublications: 0, keptStatus: true, changedPublications: fileCount,
            arrivedDiffReads: fileCount * 2,
        });

        getDiffState.mockClear();
        model.step(1);
        expect(reveal).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: matchingPaths[0] }));
        model.step(-1);
        expect(reveal).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: lastPath }));
        expect(model.status).toMatchObject({ current: fileCount + 1 });
        expect(getDiffState).not.toHaveBeenCalled();
        unsubscribe();
        dispose();
    });
});
