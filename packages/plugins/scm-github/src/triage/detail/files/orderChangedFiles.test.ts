import { describe, expect, it, vi } from 'vitest';

import { GITHUB_DETAIL_BOUNDS_V1, projectGithubChangedFileRows, type GithubProjectedChangedFileRowV1 } from '../projection.js';
import { GithubChangedFilesResultV1Schema } from '../contracts.js';

import {
  classifyGithubChangedFile,
  groupGithubChangedFiles,
  orderGithubChangedFiles,
} from './orderChangedFiles.js';

function row(path: string): GithubProjectedChangedFileRowV1 {
  return Object.freeze({
    path,
    status: 'modified',
    additions: 1,
    deletions: 1,
    changes: 2,
    diffAvailable: true,
  });
}

function orderedPaths(paths: readonly string[]): readonly string[] {
  return orderGithubChangedFiles(paths.map(row)).map((entry) => entry.row.path);
}

describe('GitHub changed-file reading order', () => {
  it('orders GitHub changed files source, related tests, then generated paths and imports deterministically', () => {
    const raw = [
      { filename: 'yarn.lock', status: 'modified' },
      { filename: 'src/a.test.ts', status: 'modified' },
      { filename: 'src/z.test.ts', status: 'modified' },
      { filename: 'src/a.ts', status: 'modified', patch: "@@ -1 +1 @@\n+import { value } from './z';" },
      { filename: 'src/z.ts', status: 'modified', patch: '@@ -0,0 +1 @@\n+export const value = 1;' },
    ];
    const readOrder = (files: typeof raw) => {
      const page = projectGithubChangedFileRows(files, GITHUB_DETAIL_BOUNDS_V1);
      const result = GithubChangedFilesResultV1Schema.parse({ kind: 'changedFiles', ...page });
      if (result.kind !== 'changedFiles') throw new Error('Expected changed files');
      return orderGithubChangedFiles(result.rows).map((entry) => entry.row.path);
    };
    expect(readOrder(raw)).toEqual(['src/z.ts', 'src/z.test.ts', 'src/a.ts', 'src/a.test.ts', 'yarn.lock']);
    expect(readOrder([...raw].reverse())).toEqual(readOrder(raw));
  });

  it('falls back to lexical source order for missing, unresolved, removed or cyclic imports', () => {
    const page = projectGithubChangedFileRows([
      { filename: 'src/c.ts', status: 'modified', patch: "@@ -1 +1 @@\n+import value from './a';" },
      { filename: 'src/a.ts', status: 'modified', patch: "@@ -1 +1 @@\n+import value from './c';" },
      { filename: 'src/b.ts', status: 'modified', patch: "@@ -1 +1 @@\n-import value from './z';\n+import value from './missing';" },
      { filename: 'src/z.ts', status: 'modified' },
    ], GITHUB_DETAIL_BOUNDS_V1);
    expect(orderGithubChangedFiles(page.rows).map((entry) => entry.row.path))
      .toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/z.ts']);
  });

  it('does not invent dependencies from deleted imports, comments or ambiguous targets', () => {
    for (const patch of [
      "@@ -1 +1 @@\n-import value from './z';\n+export const value = 1;",
      "@@ -1 +1 @@\n+// import value from './z';",
      "@@ -1 +1,3 @@\n+/*\n+import value from './z';\n+*/",
      "@@ -1 +1 @@\n+import value from './z';",
    ]) {
      const page = projectGithubChangedFileRows([
        { filename: 'src/z.ts', status: 'modified' },
        { filename: 'src/z.tsx', status: 'modified' },
        { filename: 'src/a.ts', status: 'modified', patch },
      ], GITHUB_DETAIL_BOUNDS_V1);
      expect(orderGithubChangedFiles(page.rows).map((entry) => entry.row.path))
        .toEqual(['src/a.ts', 'src/z.ts', 'src/z.tsx']);
    }
  });
  it('reads source first, then tests, then generated output', () => {
    // The provider order is deliberately hostile: lockfile churn first, the
    // code last. Raw provider order and plain alphabetical order both fail here.
    expect(orderedPaths([
      'yarn.lock',
      'src/session/__tests__/pump.test.ts',
      'dist/bundle.js',
      'src/session/pump.ts',
      'src/session/frame.ts',
    ])).toEqual([
      'src/session/frame.ts',
      'src/session/pump.ts',
      'src/session/__tests__/pump.test.ts',
      'dist/bundle.js',
      'yarn.lock',
    ]);
  });

  it('orders paired tests by the position of the source they cover', () => {
    const ordered = orderGithubChangedFiles([
      row('src/z.test.ts'),
      row('src/a.test.ts'),
      row('src/z.ts'),
      row('src/a.ts'),
    ]);

    expect(ordered.map((entry) => entry.row.path)).toEqual([
      'src/a.ts',
      'src/a.test.ts',
      'src/z.ts',
      'src/z.test.ts',
    ]);
    expect(ordered.map((entry) => entry.pairedSourcePath)).toEqual([
      null,
      'src/a.ts',
      null,
      'src/z.ts',
    ]);
  });

  it('leaves an unpaired test in the test band rather than guessing a source relationship', () => {
    const ordered = orderGithubChangedFiles([
      row('src/orphan.test.ts'),
      row('src/pump.test.ts'),
      row('src/pump.ts'),
    ]);

    expect(ordered.map((entry) => entry.row.path)).toEqual([
      'src/pump.ts',
      'src/pump.test.ts',
      'src/orphan.test.ts',
    ]);
    // A test whose counterpart is not in this pull request pairs with nothing;
    // an invented pairing changes what a reviewer believes they are reading.
    expect(ordered[2]?.pairedSourcePath).toBeNull();
    expect(ordered[2]?.band).toBe('test');
  });

  it('prefers the nearest source when several changed files share a base name', () => {
    const ordered = orderGithubChangedFiles([
      row('packages/b/src/pump.test.ts'),
      row('packages/a/src/pump.ts'),
      row('packages/b/src/pump.ts'),
    ]);
    const test = ordered.find((entry) => entry.band === 'test');
    expect(test?.pairedSourcePath).toBe('packages/b/src/pump.ts');
  });

  it('pairs a nested test with the closest enclosing source regardless of input order', () => {
    const testPath = 'packages/widget/src/__tests__/index.test.ts';
    const nestedSourcePath = 'packages/widget/src/index.ts';
    const paths = ['index.ts', testPath, nestedSourcePath];

    for (const input of [paths, [...paths].reverse()]) {
      const ordered = orderGithubChangedFiles(input.map(row));
      expect(ordered.map(entry => entry.row.path)).toEqual(['index.ts', nestedSourcePath, testPath]);
      expect(ordered.at(-1)?.pairedSourcePath).toBe(nestedSourcePath);
    }
  });

  it('classifies machine output as generated even inside a test tree', () => {
    // A snapshot inside `__tests__` is churn, not a test a reviewer reads.
    expect(classifyGithubChangedFile('src/__tests__/__snapshots__/pump.test.ts.snap'))
      .toBe('generated');
    expect(classifyGithubChangedFile('src/__generated__/schema.ts')).toBe('generated');
    expect(classifyGithubChangedFile('pnpm-lock.yaml')).toBe('generated');
    expect(classifyGithubChangedFile('web/app.min.js')).toBe('generated');
    expect(classifyGithubChangedFile('api/client.generated.ts')).toBe('generated');
    expect(classifyGithubChangedFile('src/session/pump_test.go')).toBe('test');
    expect(classifyGithubChangedFile('e2e/login.ts')).toBe('test');
    expect(classifyGithubChangedFile('src/session/pump.ts')).toBe('source');
    // `testing.ts` is not a test: the marker must end the stem.
    expect(classifyGithubChangedFile('src/testing.ts')).toBe('source');
  });

  it('recognizes mocks, fixtures and stubs inside test trees, with generated output still taking precedence', () => {
    expect([
      './src\\tests\\__mocks__\\pump.test.ts',
      'tests/fixtures/pump.json',
      'src/testkit/pump.ts',
      'src/pump.mock.ts',
      'src/pump_stub.go',
      'tests/fixtures/pump.test.ts.snap',
      'src/mockResolver.ts',
    ].map(classifyGithubChangedFile)).toEqual([
      'mock', 'mock', 'mock', 'mock', 'mock', 'generated', 'source',
    ]);
  });

  it('produces the same order regardless of the order GitHub returned', () => {
    const paths = [
      'src/a.ts',
      'src/a.test.ts',
      'src/b.ts',
      'src/b.spec.ts',
      'go.sum',
      'src/nested/c.ts',
    ];
    const forward = orderedPaths(paths);
    const reversed = orderedPaths([...paths].reverse());
    expect(reversed).toEqual(forward);
  });

  it('totals the rows shown together, retaining rename identity and exact reported binary zero', () => {
    const projection = projectGithubChangedFileRows([
      { filename: 'src/pump.ts', previous_filename: 'src/motor.ts', status: 'renamed', additions: 8, deletions: 1 },
      { filename: 'src/pump.test.ts', status: 'modified', additions: 5, deletions: 2 },
      { filename: 'tests/fixtures/pump.png', status: 'added', additions: 0, deletions: 0 },
      { filename: 'tests/other.test.ts', status: 'modified', additions: 1, deletions: 4 },
    ], GITHUB_DETAIL_BOUNDS_V1);
    const ordered = orderGithubChangedFiles(projection.rows);
    const { sections, partial } = groupGithubChangedFiles(ordered, projection);
    expect(partial).toBe(false);
    expect(sections.map(({ band, rows, lines }) => [band, rows.map(file => file.path), lines])).toEqual([
      ['source', ['src/pump.ts', 'src/pump.test.ts'], { additions: 13, deletions: 3 }],
      ['test', ['tests/other.test.ts'], { additions: 1, deletions: 4 }],
      ['mock', ['tests/fixtures/pump.png'], { additions: 0, deletions: 0 }],
    ]);
    expect(sections[0]?.rows[0]).toBe(projection.rows[0]);
    expect(sections[0]?.rows[0]?.previousPath).toBe('src/motor.ts');

    const selected = projection.rows.filter(file => file.path !== 'src/pump.test.ts');
    expect(groupGithubChangedFiles(orderGithubChangedFiles(selected), projection).sections[0]?.lines)
      .toEqual({ additions: 8, deletions: 1 });
    expect(groupGithubChangedFiles(ordered, { projectionTruncated: true, omittedRowCount: 0 }).partial).toBe(true);
    expect(groupGithubChangedFiles(ordered, { projectionTruncated: false, omittedRowCount: 1 }).partial).toBe(true);
  });

  it('preserves deterministic lexical tie-breaking in Kahn topological sort across diamond and chain graphs', () => {
    const withImports = (path: string, importSpecifiers: readonly string[]): GithubProjectedChangedFileRowV1 => Object.freeze({
      ...row(path),
      importSpecifiers,
    });
    // d -> b, d -> c; b -> a; c -> a; e (independent); a -> z
    // Ready initially: e, z. Lexical min is e, then z -> unlocks a -> unlocks b, c -> lexical min b, then c -> unlocks d.
    const rows = [
      withImports('src/d.ts', ['./b', './c']),
      withImports('src/b.ts', ['./a']),
      withImports('src/c.ts', ['./a']),
      withImports('src/a.ts', ['./z']),
      withImports('src/e.ts', []),
      withImports('src/z.ts', []),
    ];
    expect(orderGithubChangedFiles(rows).map((entry) => entry.row.path)).toEqual([
      'src/e.ts',
      'src/z.ts',
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
      'src/d.ts',
    ]);
    expect(orderGithubChangedFiles([...rows].reverse()).map((entry) => entry.row.path)).toEqual([
      'src/e.ts',
      'src/z.ts',
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
      'src/d.ts',
    ]);
  });

  it('orders 400 source + 400 test files in O((F+E) log F + S + T) without O(T*S) toLowerCase scans', () => {
    const count = 400;
    const rows: GithubProjectedChangedFileRowV1[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = String(i).padStart(4, '0');
      const nextId = String(i + 1).padStart(4, '0');
      rows.push(Object.freeze({
        ...row(`src/pkg${i % 10}/mod_${id}.ts`),
        ...(i + 1 < count && (i + 1) % 10 === i % 10 ? { importSpecifiers: [`./mod_${nextId}`] } : {}),
      }));
      rows.push(row(`src/pkg${i % 10}/mod_${id}.test.ts`));
    }

    const toLowerSpy = vi.spyOn(String.prototype, 'toLowerCase');
    try {
      const ordered = orderGithubChangedFiles(rows);
      expect(ordered.length).toBe(count * 2);
      // Every test pairs with its exact same-directory source.
      const pairedTests = ordered.filter((entry) => entry.band === 'test');
      expect(pairedTests.length).toBe(count);
      expect(pairedTests.every((entry) => entry.pairedSourcePath !== null)).toBe(true);
      // Without pre-indexed Map<loweredStem, candidates>, 400x400 runs 161,601 toLowerCase() calls.
      expect(toLowerSpy.mock.calls.length).toBeLessThan(10_000);
    } finally {
      toLowerSpy.mockRestore();
    }
  });
});
