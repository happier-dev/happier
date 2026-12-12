import { describe, expect, it } from 'vitest';

import { designFolderTree, readDesignFolderList, type DesignFolder } from './designHomeFolders.js';

it('preserves the Artifact organization refusal for the Home folder list', () => {
  expect(() => readDesignFolderList({ status: 'unavailable', reason: 'account_data_unavailable' }))
    .toThrow('account_data_unavailable');
});

describe('designFolderTree', () => {
  it('computes nested counts, sorted children, paths, and stable empty child arrays without per-design ancestor rescans', () => {
    const folders: DesignFolder[] = [
      { id: 'root-b', name: 'Beta', parentId: null },
      { id: 'root-a', name: 'Alpha', parentId: null },
      { id: 'child', name: 'Child', parentId: 'root-a' },
      { id: 'leaf', name: 'Leaf', parentId: 'child' },
      { id: 'orphan', name: 'Orphan', parentId: 'deleted-parent' },
      { id: 'cycle-a', name: 'Cycle A', parentId: 'cycle-b' },
      { id: 'cycle-b', name: 'Cycle B', parentId: 'cycle-a' },
    ];
    const designIds = Array.from({ length: 1000 }, (_, i) => `d-${i}`);
    const placements = new Map<string, string | null>(
      designIds.map((id, i) => [id, i < 600 ? 'leaf' : i < 900 ? 'child' : i < 950 ? 'cycle-a' : 'missing-folder']),
    );

    const tree = designFolderTree(folders, designIds, placements);

    expect(tree.childrenOf(null).map((f) => f.id)).toEqual(['root-a', 'root-b', 'orphan']);
    expect(tree.count('leaf')).toBe(600);
    expect(tree.count('child')).toBe(900);
    expect(tree.count('root-a')).toBe(900);
    expect(tree.count('root-b')).toBe(0);
    expect(tree.count('cycle-a')).toBe(50);
    expect(tree.count('cycle-b')).toBe(50);
    expect(tree.path('leaf').map((f) => f.id)).toEqual(['root-a', 'child', 'leaf']);
    // Leaf folders share the exact same empty array identity instead of allocating per call.
    expect(tree.childrenOf('leaf')).toBe(tree.childrenOf('root-b'));
    expect(tree.childrenOf('leaf')).toHaveLength(0);
  });
});
