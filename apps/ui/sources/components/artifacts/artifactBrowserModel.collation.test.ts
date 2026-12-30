import { expect, it, vi } from 'vitest';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

it('shares one base collator across title and folder sorts without changing accent or case ordering', async () => {
  const titles = ['Éclair', 'alpha', 'Álpha', 'ALPHA', 'Zulu', 'äther', 'Beta', 'eclair', 'A10', 'A2'];
  const expected = [...titles].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  const descriptor = Object.getOwnPropertyDescriptor(Intl, 'Collator')!;
  const RealCollator = Intl.Collator;
  const realLocaleCompare = String.prototype.localeCompare;
  let constructions = 0;
  let optionComparisons = 0;
  // Intl is the platform boundary; all comparisons still execute its real implementation.
  Object.defineProperty(Intl, 'Collator', { ...descriptor, value: function CountingCollator(...args: ConstructorParameters<typeof Intl.Collator>) {
    if (args[0] === undefined && args[1]?.sensitivity === 'base') constructions++;
    return new RealCollator(...args);
  } });
  vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, other, locales, options) {
    if (locales === undefined && options?.sensitivity === 'base') optionComparisons++;
    return realLocaleCompare.call(this, other, locales, options);
  });
  try {
    vi.resetModules();
    const { projectArtifactBrowserRows, projectArtifactBrowserTree } = await import('./artifactBrowserModel');
    const artifacts: DecryptedArtifact[] = titles.map((title, index) => ({
      id: `sort-${index}`, title, header: { title }, isDecrypted: true,
      headerVersion: 1, bodyVersion: 1, seq: 1, body: '',
      createdAt: 1, updatedAt: 1, access: 'owner', storageMode: 'plain',
    }));
    const filter = { kind: 'all', query: '', sort: 'title_asc' } as const;
    expect(projectArtifactBrowserRows(artifacts, filter).map(row => row.artifact.title)).toEqual(expected);
    expect(projectArtifactBrowserRows(artifacts, { ...filter, sort: 'size_desc' }).map(row => row.artifact.title)).toEqual(expected);
    const folders = { v: 1 as const, folders: titles.map((name, index) => ({ id: `folder-${index}`, name, parentId: null })), artifactHeadersById: {} };
    expect(projectArtifactBrowserTree([], filter, { folders }).map(node => node.title)).toEqual(expected);
    expect(constructions + optionComparisons).toBe(1);
  } finally {
    Object.defineProperty(Intl, 'Collator', descriptor);
    vi.restoreAllMocks();
  }
});
