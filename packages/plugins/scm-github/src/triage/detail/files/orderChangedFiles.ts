import type { GithubPageProjectionV1, GithubProjectedChangedFileRowV1 } from '../projection.js';

/**
 * The one source-local ordering owner for the GitHub changed-file list.
 *
 * GitHub returns changed files in an order that is stable but not useful: a
 * reader opening a pull request wants the code first, the tests that go with it
 * beside them, and the lockfile churn last. This module states that reading
 * order once, deterministically, and hands the result to the public Plugin UI
 * `List` grouping owner.
 *
 * It creates no tree, no generic ordering framework and no second file model.
 * The projector supplies only directly readable relative import declarations,
 * never patch bodies. Missing or ambiguous evidence keeps lexical ordering.
 *
 * Every rule below is a recognition rule, never a guess. A test file whose
 * source counterpart is not in this pull request stays in the test band rather
 * than being attached to a source file it merely resembles, because an invented
 * pairing changes what a reviewer believes they are reading.
 */

const BANDS = ['source', 'test', 'mock', 'generated'] as const;

export type GithubChangedFileBandV1 = typeof BANDS[number];

export type GithubOrderedChangedFileV1<TRow extends GithubProjectedChangedFileRowV1 = GithubProjectedChangedFileRowV1> = Readonly<{
  row: TRow;
  band: GithubChangedFileBandV1;
  /** The source path this test is recognizably paired with, when there is one. */
  pairedSourcePath: string | null;
}>;

export type GithubChangedFileSectionV1<TRow extends GithubProjectedChangedFileRowV1 = GithubProjectedChangedFileRowV1> = Readonly<{
  band: GithubChangedFileBandV1;
  rows: readonly TRow[];
  lines: Readonly<{ additions: number; deletions: number }>;
}>;

export type GithubChangedFilesCoverageV1 = Pick<GithubPageProjectionV1<GithubProjectedChangedFileRowV1>,
  'projectionTruncated' | 'omittedRowCount'>;

/** Directory names whose contents are produced rather than written. */
const GENERATED_SEGMENTS: ReadonlySet<string> = new Set([
  '__generated__',
  '__snapshots__',
  'build',
  'coverage',
  'dist',
  'generated',
  'node_modules',
  'out',
  'vendor',
]);

/** Whole file names that are machine-maintained wherever they appear. */
const GENERATED_FILE_NAMES: ReadonlySet<string> = new Set([
  'cargo.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
  'package-lock.json',
  'pnpm-lock.yaml',
  'poetry.lock',
  'yarn.lock',
]);

const GENERATED_SUFFIXES: readonly string[] = Object.freeze([
  '.lock',
  '.map',
  '.min.js',
  '.min.css',
  '.snap',
]);

/** Explicit names for test support trees, including those nested under Tests. */
const MOCK_SEGMENTS: ReadonlySet<string> = new Set([
  '__fixtures__',
  '__mocks__',
  '__stubs__',
  'fixtures',
  'mock',
  'mocks',
  'stubs',
  'testkit',
  'testkits',
]);

const MOCK_MARKER = /[._-](?:mocks?|fixtures?|stubs?)(?:\.|$)/u;

/** Directory names that mean "this tree is tests". */
const TEST_SEGMENTS: ReadonlySet<string> = new Set([
  '__tests__',
  'e2e',
  'spec',
  'test',
  'tests',
]);

/**
 * The test markers this recognizer accepts inside a base name.
 *
 * They are the conventions that actually appear in first-party and third-party
 * repositories; a name that carries none of them is not treated as a test on the
 * strength of resembling one.
 */
const TEST_MARKERS: readonly string[] = Object.freeze([
  '.test',
  '.spec',
  '_test',
  '-test',
  '_spec',
  '-spec',
]);

/** Separators unified and a leading `./` removed; the path itself is untouched. */
function normalizePath(path: string): string {
  return path.replace(/\\/gu, '/').replace(/^\.\//u, '');
}

function segmentsOf(path: string): readonly string[] {
  return normalizePath(path).split('/').filter((segment) => segment.length > 0);
}

function baseNameOf(path: string): string {
  const segments = segmentsOf(path);
  return segments[segments.length - 1] ?? '';
}

function directoryOf(path: string): string {
  const segments = segmentsOf(path);
  return segments.slice(0, -1).join('/');
}

/**
 * The base name with its FINAL extension removed: `pump.test.ts` becomes
 * `pump.test`, and `pump.ts` becomes `pump`.
 *
 * Stripping only the last one is what makes a test marker visible: removing
 * every extension would reduce `pump.test.ts` to `pump`, and the recognizer
 * would then classify every test in the repository as source. A dotfile keeps
 * its whole name, because its leading dot is not an extension.
 */
function withoutExtension(baseName: string): string {
  const lastDot = baseName.lastIndexOf('.');
  return lastDot > 0 ? baseName.slice(0, lastDot) : baseName;
}

export function classifyGithubChangedFile(path: string): GithubChangedFileBandV1 {
  const directories = normalizePath(path).toLowerCase().split('/');
  const baseName = directories.pop() ?? '';
  // Generated is decided first: a snapshot inside `__tests__` is machine output,
  // and reading it as a test would put churn in the band a reviewer reads.
  if (GENERATED_FILE_NAMES.has(baseName)
    || GENERATED_SUFFIXES.some((suffix) => baseName.endsWith(suffix))
    || baseName.includes('.generated.')
    || directories.some((segment) => GENERATED_SEGMENTS.has(segment))) {
    return 'generated';
  }
  const stem = withoutExtension(baseName);
  if (MOCK_MARKER.test(stem) || directories.some((segment) => MOCK_SEGMENTS.has(segment))) {
    return 'mock';
  }
  return TEST_MARKERS.some((marker) => stem.endsWith(marker))
    || directories.some((segment) => TEST_SEGMENTS.has(segment))
    ? 'test'
    : 'source';
}

/** The source base name a test base name is named after, or `null`. */
function sourceStemOfTest(path: string): string | null {
  const stem = withoutExtension(baseNameOf(path));
  const lowered = stem.toLowerCase();
  for (const marker of TEST_MARKERS) {
    if (lowered.endsWith(marker) && lowered.length > marker.length) {
      return stem.slice(0, stem.length - marker.length);
    }
  }
  return null;
}

/** Deterministic path comparison: code-unit order over the normalized path. */
function comparePaths(left: string, right: string): number {
  const a = normalizePath(left);
  const b = normalizePath(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Only complete single-line JS/TS static imports in added/context patch lines. */
export function readGithubChangedFileImportSpecifiers(path: string, patch: unknown): readonly string[] {
  if (typeof patch !== 'string' || !/\.[cm]?[jt]sx?$/u.test(path)) return [];
  const imports = new Set<string>();
  let inHunk = false;
  let inComment = false;
  for (const line of patch.split(/\r?\n/u)) {
    if (line.startsWith('@@')) { inHunk = true; inComment = false; continue; }
    if (!inHunk || (line[0] !== '+' && line[0] !== ' ') || line.startsWith('+++')) continue;
    const statement = line.slice(1).trim();
    if (inComment) { if (statement.includes('*/')) inComment = false; continue; }
    if (statement.startsWith('/*')) { inComment = !statement.includes('*/'); continue; }
    const match = /^import\s+(?:(?:type\s+)?[\w$*{}, \t]+\s+from\s+)?(['"])(\.{1,2}\/[^'"\r\n\\]+)\1\s*;?\s*(?:\/\/.*)?$/u.exec(statement);
    if (match?.[2]) imports.add(match[2]);
  }
  return [...imports].sort(comparePaths);
}

/** Resolve only an unambiguous changed JS/TS path; no aliases or repository scan. */
function importedSourcePath(importer: string, specifier: string, sourcePaths: ReadonlySet<string>): string | null {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return null;
  const segments = [...directoryOf(importer).split('/'), ...specifier.split('/')];
  const normalized: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') { if (normalized.length === 0) return null; normalized.pop(); }
    else normalized.push(segment);
  }
  const base = normalized.join('/');
  if (sourcePaths.has(base)) return base;
  const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];
  const candidates = /\.[^/]+$/u.test(base)
    ? /\.[cm]?js$/u.test(base)
      ? [base.replace(/\.js$/u, '.ts').replace(/\.mjs$/u, '.mts').replace(/\.cjs$/u, '.cts')]
      : []
    : extensions.flatMap((extension) => [base + extension, `${base}/index${extension}`]);
  const matches = candidates.filter((candidate) => sourcePaths.has(candidate));
  return matches.length === 1 ? matches[0]! : null;
}

function pushMinHeap(heap: number[], value: number): void {
  heap.push(value);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (heap[parent]! <= heap[index]!) break;
    const tmp = heap[parent]!;
    heap[parent] = heap[index]!;
    heap[index] = tmp;
    index = parent;
  }
}

function popMinHeap(heap: number[]): number {
  const min = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let index = 0;
    const length = heap.length;
    while (true) {
      const left = (index << 1) + 1;
      const right = left + 1;
      let smallest = index;
      if (left < length && heap[left]! < heap[smallest]!) smallest = left;
      if (right < length && heap[right]! < heap[smallest]!) smallest = right;
      if (smallest === index) break;
      const tmp = heap[index]!;
      heap[index] = heap[smallest]!;
      heap[smallest] = tmp;
      index = smallest;
    }
  }
  return min;
}

function orderSourcePaths(rows: readonly GithubProjectedChangedFileRowV1[]): readonly string[] {
  const lexical = rows.map((row) => row.path).sort(comparePaths);
  const normalizedByIndex = lexical.map(normalizePath);
  const normalizedPaths = new Set(normalizedByIndex);
  const specifiersByPath = new Map(rows.map((row) => [row.path, row.importSpecifiers]));

  const inDegree = new Int32Array(lexical.length);
  const dependentsByNormPath = new Map<string, number[]>();
  const readyHeap: number[] = [];

  for (let index = 0; index < lexical.length; index += 1) {
    const path = lexical[index]!;
    const normPath = normalizedByIndex[index]!;
    const specifiers = specifiersByPath.get(path);
    if (specifiers !== undefined && specifiers.length > 0) {
      const uniqueDeps = new Set<string>();
      for (const specifier of specifiers) {
        const dep = importedSourcePath(path, specifier, normalizedPaths);
        if (dep !== null && dep !== normPath) uniqueDeps.add(dep);
      }
      inDegree[index] = uniqueDeps.size;
      for (const dep of uniqueDeps) {
        let dependents = dependentsByNormPath.get(dep);
        if (dependents === undefined) {
          dependents = [];
          dependentsByNormPath.set(dep, dependents);
        }
        dependents.push(index);
      }
    }
    if (inDegree[index] === 0) {
      // Indices arrive in strictly ascending lexical order, so append preserves min-heap order.
      readyHeap.push(index);
    }
  }

  const ordered: string[] = [];
  const emittedNorm = new Set<string>();
  while (readyHeap.length > 0) {
    const index = popMinHeap(readyHeap);
    ordered.push(lexical[index]!);
    const norm = normalizedByIndex[index]!;
    if (!emittedNorm.has(norm)) {
      emittedNorm.add(norm);
      const dependents = dependentsByNormPath.get(norm);
      if (dependents !== undefined) {
        for (const dependentIndex of dependents) {
          const nextDegree = inDegree[dependentIndex]! - 1;
          inDegree[dependentIndex] = nextDegree;
          if (nextDegree === 0) pushMinHeap(readyHeap, dependentIndex);
        }
      }
    }
  }
  // A cycle cannot supply a truthful dependency order; retain the stable
  // lexical band rather than let provider arrival order break the tie.
  return ordered.length === lexical.length ? ordered : lexical;
}

type IndexedSourceCandidateV1 = Readonly<{
  path: string;
  normalizedPath: string;
  directory: string;
}>;

function indexSourceCandidatesByStem(
  sourcePaths: readonly string[],
): ReadonlyMap<string, readonly IndexedSourceCandidateV1[]> {
  const byStem = new Map<string, IndexedSourceCandidateV1[]>();
  for (const path of sourcePaths) {
    const normalizedPath = normalizePath(path);
    const segments = normalizedPath.split('/').filter((segment) => segment.length > 0);
    const baseName = segments[segments.length - 1] ?? '';
    const loweredStem = withoutExtension(baseName).toLowerCase();
    const candidate: IndexedSourceCandidateV1 = {
      path,
      normalizedPath,
      directory: segments.slice(0, -1).join('/'),
    };
    const bucket = byStem.get(loweredStem);
    if (bucket === undefined) byStem.set(loweredStem, [candidate]);
    else bucket.push(candidate);
  }
  return byStem;
}

/**
 * Finds the changed source path a changed test is recognizably paired with.
 *
 * Recognizable means the test's own base name names it. The nearest match wins —
 * same directory first, then the closest enclosing directory — and ties are
 * broken by path order, so the pairing is a function of the changed set and not
 * of the order GitHub happened to return it in. A test whose counterpart is not
 * in this pull request pairs with nothing.
 */
function findPairedSourcePath(
  testPath: string,
  sourceCandidatesByStem: ReadonlyMap<string, readonly IndexedSourceCandidateV1[]>,
): string | null {
  const stem = sourceStemOfTest(testPath);
  if (stem === null || stem === '') return null;
  const candidates = sourceCandidatesByStem.get(stem.toLowerCase());
  if (candidates === undefined) return null;
  const testDirectory = directoryOf(testPath);

  let best: Readonly<{ path: string; normalizedPath: string; enclosingLength: number }> | null = null;
  for (const candidate of candidates) {
    const candidateDirectory = candidate.directory;
    // Enclosing directories are prefixes of the same path, so the longest is the closest.
    const encloses = candidateDirectory === testDirectory || candidateDirectory === ''
      || testDirectory.startsWith(`${candidateDirectory}/`);
    const enclosingLength = encloses ? candidateDirectory.length : -1;
    if (
      best === null
      || enclosingLength > best.enclosingLength
      || (enclosingLength === best.enclosingLength && candidate.normalizedPath < best.normalizedPath)
    ) {
      best = { path: candidate.path, normalizedPath: candidate.normalizedPath, enclosingLength };
    }
  }
  return best?.path ?? null;
}

/**
 * Orders one changed-file set into its deterministic reading order.
 *
 * Sources and their paired tests run first, then unpaired tests, mocks and generated output. Source dependencies
 * precede their importers when the patch proves the relationship; otherwise
 * normalized path order breaks ties. A paired test immediately follows its source; an unpaired test stays in the test band.
 */
export function orderGithubChangedFiles<TRow extends GithubProjectedChangedFileRowV1>(
  rows: readonly TRow[],
): readonly GithubOrderedChangedFileV1<TRow>[] {
  const banded = rows.map((row) => Object.freeze({
    row,
    band: classifyGithubChangedFile(row.path),
  }));

  const sourcePaths = orderSourcePaths(banded
    .filter((entry) => entry.band === 'source')
    .map((entry) => entry.row));
  const sourceRank = new Map<string, number>(
    sourcePaths.map((path, index) => [path, index] as const),
  );
  const sourceCandidatesByStem = indexSourceCandidatesByStem(sourcePaths);

  const source: GithubOrderedChangedFileV1<TRow>[] = [];
  const tests: Array<GithubOrderedChangedFileV1<TRow> & Readonly<{ rank: number }>> = [];
  const lexicalBands: Record<'mock' | 'generated', GithubOrderedChangedFileV1<TRow>[]> = {
    mock: [],
    generated: [],
  };

  for (const entry of banded) {
    if (entry.band === 'source') {
      source.push(Object.freeze({ row: entry.row, band: 'source' as const, pairedSourcePath: null }));
      continue;
    }
    if (entry.band !== 'test') {
      lexicalBands[entry.band].push(Object.freeze({
        row: entry.row,
        band: entry.band,
        pairedSourcePath: null,
      }));
      continue;
    }
    const pairedSourcePath = findPairedSourcePath(entry.row.path, sourceCandidatesByStem);
    tests.push(Object.freeze({
      row: entry.row,
      band: 'test' as const,
      pairedSourcePath,
      // An unpaired test sorts after every paired one, in path order.
      rank: pairedSourcePath === null
        ? Number.MAX_SAFE_INTEGER
        : sourceRank.get(pairedSourcePath) ?? Number.MAX_SAFE_INTEGER,
    }));
  }

  source.sort((left, right) => sourceRank.get(left.row.path)! - sourceRank.get(right.row.path)!);
  for (const band of Object.values(lexicalBands)) {
    band.sort((left, right) => comparePaths(left.row.path, right.row.path));
  }
  tests.sort((left, right) => (
    left.rank - right.rank || comparePaths(left.row.path, right.row.path)
  ));

  const paired = new Map<string, GithubOrderedChangedFileV1<TRow>[]>();
  for (const entry of tests) {
    if (entry.pairedSourcePath === null) continue;
    const group = paired.get(entry.pairedSourcePath) ?? [];
    group.push(entry);
    paired.set(entry.pairedSourcePath, group);
  }
  return Object.freeze([
    ...source.flatMap((entry) => [entry, ...(paired.get(entry.row.path) ?? [])]),
    ...tests.filter(entry => entry.pairedSourcePath === null).map((entry) => Object.freeze({
      row: entry.row,
      band: entry.band,
      pairedSourcePath: entry.pairedSourcePath,
    })),
    ...lexicalBands.mock,
    ...lexicalBands.generated,
  ]);
}

/**
 * The ordered selection as the groups the public `List` sectioned arm
 * consumes. An empty band is absent rather than a titled empty group.
 */
export function groupGithubChangedFiles<TRow extends GithubProjectedChangedFileRowV1>(
  ordered: readonly GithubOrderedChangedFileV1<TRow>[],
  coverage: GithubChangedFilesCoverageV1,
): Readonly<{ sections: readonly GithubChangedFileSectionV1<TRow>[]; partial: boolean }> {
  const grouped = new Map<GithubChangedFileBandV1, { rows: TRow[]; additions: number; deletions: number }>();
  for (const { band, row, pairedSourcePath } of ordered) {
    // A paired test's churn belongs to the same visible band as the test row.
    const displayedBand = pairedSourcePath === null ? band : 'source';
    let section = grouped.get(displayedBand);
    if (section === undefined) {
      section = { rows: [], additions: 0, deletions: 0 };
      grouped.set(displayedBand, section);
    }
    section.rows.push(row);
    section.additions += row.additions;
    section.deletions += row.deletions;
  }
  const sections = BANDS.flatMap(band => {
    const section = grouped.get(band);
    return section === undefined ? [] : [Object.freeze({
      band,
      rows: Object.freeze(section.rows),
      lines: Object.freeze({ additions: section.additions, deletions: section.deletions }),
    })];
  });
  return Object.freeze({
    sections: Object.freeze(sections),
    partial: coverage.projectionTruncated || coverage.omittedRowCount > 0,
  });
}
