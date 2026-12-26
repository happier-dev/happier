import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileSearchItem } from '@/sync/domains/fileSystem/fileSearchItem';
import {
    createWorkspaceFileSearchIndex,
    matchWorkspaceFileNames,
    rankFileSearchResults,
} from './workspaceFileSearchMatcher';

function makeFile(fullPath: string, fileType: 'file' | 'folder' = 'file'): FileSearchItem {
    const trimmed = fullPath.endsWith('/') ? fullPath.slice(0, -1) : fullPath;
    const slash = trimmed.lastIndexOf('/');
    const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
    const parent = slash >= 0 ? `${trimmed.slice(0, slash)}/` : '';
    return {
        fileName: fileType === 'folder' ? `${base}/` : base,
        filePath: parent,
        fullPath,
        fileType,
    };
}

function buildLargeCorpus(size: number): FileSearchItem[] {
    const words = ['session', 'store', 'list', 'row', 'view', 'model', 'composer', 'palette', 'tree', 'agent', 'service', 'search'];
    const items: FileSearchItem[] = [];
    for (let i = 0; i < size; i += 1) {
        const a = words[i % words.length]!;
        const b = words[(i * 7) % words.length]!;
        const c = words[(i * 13) % words.length]!;
        items.push(makeFile(`apps/ui/sources/${a}${i % 37}/${b}_${c}_${i}.tsx`));
    }
    return items;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('workspaceFileSearchMatcher W39-U2 bounded top-K & allocation contract', () => {
    it('produces exact identical top-12 ordering and tie-breaking across all relevance tiers', () => {
        const edgeCases: FileSearchItem[] = [
            makeFile('se'),
            makeFile('se.ts'),
            makeFile('se.test.ts'),
            makeFile('src/se.ts'),
            makeFile('src/se.config.ts'),
            makeFile('src/session.ts'),
            makeFile('src/my_se_helper.ts'),
            makeFile('src/useService.ts'),
            makeFile('src/se/index.ts'),
            makeFile('src/assets/file.ts'),
            makeFile('src/SuperEngine.ts'),
            makeFile('src/SimpleEditor.ts'),
            makeFile('src/s/e/deep.ts'),
            makeFile('src/se/', 'folder'),
            makeFile('src/se.dir/', 'folder'),
            ...buildLargeCorpus(1_500),
        ];

        const index = createWorkspaceFileSearchIndex(edgeCases);
        for (const query of ['se', 'se.ts', 'src/se', 's/e', 'se ', 'S E', 'super', 'sess', '']) {
            const matches = index.search(query);
            const full = rankFileSearchResults(matches, query);
            const top12 = rankFileSearchResults(matches, query, 12);
            expect(top12, `top-12 mismatch for query "${query}"`).toEqual(full.slice(0, 12));
            const top1 = rankFileSearchResults(matches, query, 1);
            expect(top1, `top-1 mismatch for query "${query}"`).toEqual(full.slice(0, 1));
            expect(rankFileSearchResults(matches, query, 0)).toEqual([]);
        }
    });

    it('keeps matchWorkspaceFileNames exact for subsequence and empty queries', () => {
        const items = [
            makeFile('src/SessionExplorer.ts'),
            makeFile('src/store_entry.ts'),
            makeFile('src/other.ts'),
            makeFile('src/se/', 'folder'),
        ];
        expect(matchWorkspaceFileNames(items, '').map(f => f.fullPath)).toEqual(items.map(f => f.fullPath));
        expect(matchWorkspaceFileNames(items, 'se').map(f => f.fullPath)).toEqual([
            'src/SessionExplorer.ts',
            'src/store_entry.ts',
            'src/se/',
        ]);
        expect(matchWorkspaceFileNames(items, 'xyz')).toEqual([]);
    });

    it('matches canonically equivalent filenames and preserves their original paths', () => {
        const composed = makeFile('docs/café-grün.txt');
        const decomposed = makeFile('notes/cafe\u0301-gru\u0308n.txt');
        const plain = makeFile('docs/cafe-grun.txt');
        const files = [composed, decomposed, plain];
        const index = createWorkspaceFileSearchIndex(files);

        expect(rankFileSearchResults(index.search('fe\u0301-gru\u0308'), 'fe\u0301-gru\u0308')).toEqual([composed, decomposed]);
        expect(matchWorkspaceFileNames(files, 'fé-grü')).toEqual([composed, decomposed]);
        expect(rankFileSearchResults(index.search('notes/café-grün.txt'), 'notes/café-grün.txt')).toEqual([decomposed]);
    });

    it('avoids per-match regex separator probing during bounded top-12 ranking on N=5,000 files', () => {
        const files = buildLargeCorpus(5_000);
        const index = createWorkspaceFileSearchIndex(files);
        const matches = index.search('se');
        expect(matches.length).toBeGreaterThan(2_000);

        const fullOrder = rankFileSearchResults(matches, 'se');
        const regexTestSpy = vi.spyOn(RegExp.prototype, 'test');
        const page = rankFileSearchResults(matches, 'se', 12);
        const regexCalls = regexTestSpy.mock.calls.length;
        regexTestSpy.mockRestore();

        expect(page).toEqual(fullOrder.slice(0, 12));
        expect(regexCalls).toBe(0);
    });
});
