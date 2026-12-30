import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { computeFileReplacement } from '@happier-dev/protocol/machines/workspaceFilesReplace';
import type { WorkspaceReplaceModel } from '@/sync/domains/workspaces/files/workspaceFileReplace';

vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
const { buildReplaceReviewSections, ReplaceResultSummary } = await import('./replaceReview');
const { t } = await import('@/text');

afterEach(async () => {
  await standardCleanup();
});

// The model's typed answer is the input; only the fields the result line reads are set.
function replacedModel(
  applyError: WorkspaceReplaceModel['applyError'],
): WorkspaceReplaceModel {
  return {
    results: [
      {
        path: 'src/retry.ts',
        status: 'replaced',
        matchCount: 3,
        hash: 'h',
        edits: [],
      },
    ],
    applyError,
    approval: null,
    preview: null,
    totals: { selectedFiles: 1 },
    canUndo: true,
    undoing: false,
    undo: () => undefined,
  } as unknown as WorkspaceReplaceModel;
}

function texts(screen: Awaited<ReturnType<typeof renderScreen>>): string[] {
  return screen.tree
    .findAll((node) => typeof node.props?.label === 'string')
    .map((node) => node.props.label as string);
}

it.each([
  { source: '    value', query: '^  ', expected: '  ', result: '  value' },
  { source: '    value', query: '  value', expected: '  value', result: '  ' },
  { source: ' '.repeat(80) + 'value rest', query: 'value', expected: 'value', result: ' '.repeat(80) + ' rest' },
])('highlights the removal at its original column for $query', async ({ source, query, expected, result }) => {
  const matcher = { query, replacement: '', regex: true, matchCase: true };
  const replaced = computeFileReplacement(new TextEncoder().encode(source), matcher);
  if (replaced.kind !== 'ok') throw new Error('Expected text');
  expect(new TextDecoder().decode(replaced.newBytes)).toBe(result);
  const files = [{ path: 'example.txt', hash: 'a'.repeat(64), matchCount: replaced.matches.length, matches: replaced.matches }];
  const model = {
    ...replacedModel(null), results: null, files,
    preview: { key: 'preview', targetKey: 'workspace', matcher, files, excludedUnsavedPaths: new Set(),
      notText: 0, hasMore: false, coverage: 'complete' },
    unsavedFiles: [], excluded: new Map(), totals: { selectedMatches: 1, totalMatches: 1, selectedFiles: 1, totalFiles: 1 },
  } satisfies WorkspaceReplaceModel;
  const sections = buildReplaceReviewSections({
    model, matcher, scopeLabel: 'Example', machineLabel: 'Machine',
    available: true, reachable: true, compact: false, commitOpen: () => {},
  });
  const row = sections.flatMap(section => section.kind === 'static' ? section.options : [])
    .find(option => option.label === 'example.txt:1');
  const visual = row?.labelContent;
  const label = typeof visual === 'function' ? visual() : visual;
  expect(label).toBeDefined();
  const screen = await renderScreen(<>{label}</>);
  const line = screen.tree.findAll(node => Array.isArray(node.props.children)
    && node.props.children.some((child: unknown) => typeof child === 'object' && child !== null && 'type' in child
      && child.type === Symbol.for('react.fragment'))).at(-1);
  const fragment = line?.props.children[1];
  expect(fragment?.props.children[0].props.children).toBe(expected);
});

describe('ReplaceResultSummary', () => {
  it('says an Undo refused before writing did not run, and that the files keep the replacement', async () => {
    const screen = await renderScreen(
      <ReplaceResultSummary
        model={replacedModel('unavailable')}
        machineLabel="MacBook Pro"
      />,
    );
    expect(texts(screen)).toContain(
      t('universalSearch.replace.undoDidntRun', { machine: 'MacBook Pro' }),
    );
    expect(texts(screen)).not.toContain(
      t('universalSearch.replace.undoFailed', { machine: 'MacBook Pro' }),
    );
  });

  it('keeps the generic failure for an Undo that ran but could not restore every file', async () => {
    const screen = await renderScreen(
      <ReplaceResultSummary
        model={replacedModel('failed')}
        machineLabel="MacBook Pro"
      />,
    );
    expect(texts(screen)).toContain(
      t('universalSearch.replace.undoFailed', { machine: 'MacBook Pro' }),
    );
  });

  it.each(['admission_unavailable', 'action_forbidden'] as const)(
    'says an Undo refused before writing with %s did not run',
    async (errorCode) => {
      const screen = await renderScreen(
        <ReplaceResultSummary
          model={replacedModel(errorCode)}
          machineLabel="MacBook Pro"
        />,
      );
      expect(texts(screen)).toContain(
        t('universalSearch.replace.undoDidntRun', { machine: 'MacBook Pro' }),
      );
      expect(texts(screen)).not.toContain(
        t('universalSearch.replace.outcomeUnknown', { machine: 'MacBook Pro' }),
      );
      expect(texts(screen)).not.toContain(
        t('universalSearch.replace.undoFailed', { machine: 'MacBook Pro' }),
      );
    },
  );
});
