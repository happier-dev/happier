// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { LegendListRef } from '@legendapp/list/react-native';

import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import type { ScmDiffSummaryWalkthrough } from '@happier-dev/protocol/scm/diffSummary';

import { buildWalkthroughReading, type WalkthroughLetteredCaption } from './walkthroughReading';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { ChangedFilesReviewDiffBlock } from '@/components/workspaces/scm/review/ChangedFilesReviewDiffBlock';
import { createChangedFilesReviewDiffStateSource } from '@/components/workspaces/scm/review/ChangedFilesReviewDiffStore';
import { createChangedFilesReviewFind } from '@/components/workspaces/scm/review/useChangedFilesReviewFind';
import { createThemeFixture } from '@/dev/testkit/fixtures/themeFixtures';
import { executeFindAction } from '@/keyboard/findActionRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { buildCodeLinesFromUnifiedDiff } from '@/components/ui/code/model/buildCodeLinesFromUnifiedDiff';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
// A phone: the shared popover presents as the bottom sheet (its portal and measurement are the boundary).
vi.mock('@/components/ui/popover', async (importOriginal) => {
  const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
  return createInlinePopoverModuleMock(importOriginal, { maxHeight: 400, maxWidth: 390, placement: 'bottom', presentation: 'sheet' });
});
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
// The recycler boundary mounts only the rows in its viewport. Offscreen cases move that viewport on a real scroll request.
const recycler = vi.hoisted(() => ({ windowed: false }));
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
  const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
  let moveViewport: ((index: number) => void) | undefined;
  const { module } = createCapturingLegendListMock({
    original: await importOriginal<Record<string, unknown>>(),
    renderItemLimit: 40,
    emitViewability: false,
    refHandle: { scrollToIndex: vi.fn(async ({ index, viewPosition = 0 }: { index: number; viewPosition?: number }) =>
      moveViewport?.(Math.max(0, index - Math.floor(40 * viewPosition)))) },
  });
  const WindowedList = React.forwardRef<LegendListRef, React.ComponentProps<typeof module.LegendList>>((props, ref) => {
    const [start, setStart] = React.useState(0);
    React.useLayoutEffect(() => {
      moveViewport = setStart;
      return () => { moveViewport = undefined; };
    }, []);
    return <module.LegendList {...props} ref={ref} data={props.data.slice(start)}
      renderItem={({ item, index }: { item: unknown; index: number }) => props.renderItem({ item, index: start + index })}
      keyExtractor={(item: unknown, index: number) => props.keyExtractor(item, start + index)} />;
  });
  return {
    ...module,
    LegendList: React.forwardRef<LegendListRef, React.ComponentProps<typeof module.LegendList>>((props, ref) =>
      recycler.windowed ? <WindowedList {...props} ref={ref} /> : <module.LegendList {...props} ref={ref} />),
  };
});

const { pressTestInstanceAsync, renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { WalkthroughView } = await import('./WalkthroughView');
const { WalkthroughCaptionLane, WalkthroughCaptionList, createWalkthroughCaptionFocus } = await import('./WalkthroughCaptions');

const PATH = 'labels.txt';
// Two hunks in the file; the captioned stop reads only the second one, so its card renumbers that hunk.
const foldedPassage = 'Folded label details';
const DIFF =
  [
    `diff --git a/${PATH} b/${PATH}`,
    `--- a/${PATH}`,
    `+++ b/${PATH}`,
    '@@ -1,2 +1,2 @@',
    ' fixture: walkthrough',
    '-owner: none',
    '+owner: qa',
    '@@ -20,23 +20,23 @@',
    ' section: labels',
    '-staging: off',
    '+staging: preview only',
    ' end: true',
    ...Array.from({ length: 20 }, (_, index) => index === 8 ? ` ${foldedPassage}` : ` label detail ${index}`),
  ].join('\n') + '\n';

const COMPARISON: ScmComparison = {
  id: 'walkthrough-captions',
  source: { kind: 'session', sessionId: 'captions-session' },
  repository: { rootPath: '/repo' },
  endpoints: { before: 'b0', after: 'a0' },
  inventory: {
    state: 'complete',
    reasons: [],
    files: [
      {
        path: PATH,
        changeKind: 'modified',
        binary: false,
        generated: false,
        lockfile: false,
        evidence: { state: 'available', unifiedDiff: DIFF },
        occurrences: [
          {
            id: 'owner-0',
            alias: 'c1',
            path: PATH,
            position: 0,
            before: { startLine: 1, lineCount: 2 },
            after: { startLine: 1, lineCount: 2 },
          },
          {
            id: 'staging-1',
            alias: 'c2',
            path: PATH,
            position: 1,
            before: { startLine: 20, lineCount: 23 },
            after: { startLine: 20, lineCount: 23 },
          },
        ],
      },
    ],
  },
};

const WALKTHROUGH: ScmDiffSummaryWalkthrough = {
  title: 'Review the fixture labels',
  intro: 'Two label changes.',
  otherChangeRefs: [],
  stops: [
    {
      id: 'owner',
      title: 'Name the owner',
      explanationMarkdown: 'The owner label names the QA team.',
      changeRefs: ['owner-0'],
    },
    {
      id: 'staging',
      title: 'Separate staging from the verdict',
      explanationMarkdown: 'The staging label names a preview.',
      changeRefs: ['staging-1'],
      captions: [
        {
          changeRef: 'staging-1',
          side: 'after',
          startLine: 20,
          endLine: 21,
          text: 'Staging now only previews.',
        },
        {
          changeRef: 'staging-1',
          side: 'after',
          startLine: 22,
          endLine: 22,
          text: 'The ending stays the same.',
        },
      ],
    },
  ],
};

it('on a phone, lands caption lines above the sheet and steps without a mounted marker ref', async () => {
  const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
  const { Popover } = await import('@/components/ui/popover');
  const reading = buildWalkthroughReading({ comparison: COMPARISON, walkthrough: { state: 'complete', value: WALKTHROUGH },
    analysis: null, reviewed: null });
  // The first line of A is above the rendered window. Its end line and B still have native nodes.
  const settings = storage.getState().settings;
  storage.setState({ settings: { ...settings, filesDiffFoldingEnabled: true } });
  const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}>
    <PluginSurfaceFocusEligibilityProvider active>
      <WalkthroughView reading={reading} scopeLabel="Pending changes" layout="phone" findSurfaceId="walkthrough:caption-find" />
    </PluginSurfaceFocusEligibilityProvider>
  </KeyboardShortcutProvider>, {
    createNodeMock: (element) => element.props.testID === 'walkthrough-caption-marker-A' ? null : ({
      focus: () => {}, scrollIntoView: () => {}, contains: () => false,
      measure: (callback: (...values: number[]) => void) => callback(0, 0, 22, 22, 0, 0),
      measureInWindow: (callback: (...values: number[]) => void) => callback(0, 0, 22, 22),
      measureLayout: (_relative: unknown, onSuccess: (...values: number[]) => void) => onSuccess(0, 0, 22, 22) }),
  });
  await vi.waitFor(() => expect(screen.findByTestId('walkthrough-caption-marker-B')).not.toBeNull());
  const viewer = () => screen.findAllByType(DiffViewer).find((candidate) => candidate.props.filePath === PATH
    && String(candidate.props.unifiedDiff).includes('staging: preview only'))!;
  expect(viewer().props.scrollToLineId).toBeUndefined();
  await screen.pressByTestIdAsync('walkthrough-caption-marker-B');
  await vi.waitFor(() => expect(screen.findHostByTestId('walkthrough-caption-sheet')).not.toBeNull());
  await act(async () => {
    screen.findHostByTestId('walkthrough-caption-sheet')!.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 312 } } });
  });
  // The sheet covers the bottom of the screen: the code view lands the caption's first line at its reading line, above it.
  const scrollLine = () => {
    const target = viewer().props.scrollToLineId as string | undefined;
    return buildCodeLinesFromUnifiedDiff({ unifiedDiff: viewer().props.unifiedDiff as string, hideFilePrelude: true })
      .find((entry) => entry.id === target);
  };
  await vi.waitFor(() => expect(scrollLine()?.newLine).toBe(22));

  const previousCaption = screen.findHostByTestId('walkthrough-caption-sheet')!.findAll(
    node => typeof node.type === 'string' && node.props.accessibilityLabel === 'walkthrough.explain.previousCaption',
  )[0];
  await pressTestInstanceAsync(previousCaption, 'Previous caption');
  expect(screen.getTextContent()).toContain('Staging now only previews.');
  await vi.waitFor(() => expect(scrollLine()?.newLine).toBe(20));
  await act(async () => {
    screen.findAllByType(Popover).find((popover) => popover.props.phonePresentation === 'sheet')!.props.onRequestClose();
  });
  try {
    expect(screen.getTextContent()).not.toContain(foldedPassage);
    await act(async () => {
      await expect(executeFindAction({
        actionId: 'ui.find',
        input: { target: 'walkthrough:caption-find', op: 'set', query: foldedPassage },
        context: { surface: 'agent' },
      })).resolves.toMatchObject({ ok: true, result: { status: 'results', total: 1 } });
    });
    await vi.waitFor(() => expect(scrollLine()?.renderCodeText).toBe(foldedPassage));
    expect(screen.getTextContent()).toContain(foldedPassage);
  } finally {
    await screen.unmount();
    storage.setState({ settings });
  }
});

it.each(['list', 'Next'] as const)('opens an offscreen caption by %s after the diff scrolls to it', async (entryPoint) => {
  const diff = [
    `diff --git a/${PATH} b/${PATH}`,
    '--- /dev/null',
    `+++ b/${PATH}`,
    '@@ -0,0 +1,420 @@',
    ...Array.from({ length: 420 }, (_, index) => `+Label ${index + 1}`),
  ].join('\n') + '\n';
  const captions: WalkthroughLetteredCaption[] = [
    { key: 'first', letter: 'A', startLine: 10, endLine: 10, text: 'First set of labels.' },
    { key: 'later', letter: 'B', startLine: 100, endLine: 101, text: 'Later set of labels.' },
  ].map(caption => ({
    ...caption, path: PATH, hunkIndex: 0, changeRef: 'labels', side: 'after',
    stopId: 'labels', stopNumber: 1, stopTitle: 'Review labels',
  }));
  const focus = createWalkthroughCaptionFocus();
  const diffStateSource = createChangedFilesReviewDiffStateSource();
  diffStateSource.setDiffState(PATH, { status: 'loaded', diff, error: null });
  const settings = storage.getState().settings;
  storage.setState({ settings: { ...settings, filesDiffFoldingEnabled: false } });
  recycler.windowed = true;
  const screen = await renderScreen(<>
    <WalkthroughCaptionList path={PATH} captions={captions} focus={focus} />
    <ChangedFilesReviewDiffBlock theme={createThemeFixture()} sessionId="captions-session" snapshotSignature="saved"
      filePath={PATH} diffStateSource={diffStateSource} reviewCommentsEnabled={false} reviewCommentDrafts={[]}
      hunkNotes={{ placement: 'inline', columnWidth: 0, render: () => null,
        lineCaptions: (path, unifiedDiff, render) =>
          <WalkthroughCaptionLane path={path} unifiedDiff={unifiedDiff} focus={focus} captions={captions}>
            {render}
          </WalkthroughCaptionLane>,
      }} />
  </>, {
    createNodeMock: () => ({
      focus: () => {}, scrollIntoView: () => {},
      measure: (callback: (...values: number[]) => void) => callback(0, 0, 22, 22, 0, 0),
      measureInWindow: (callback: (...values: number[]) => void) => callback(0, 0, 22, 22),
      measureLayout: (_relative: unknown, onSuccess: (...values: number[]) => void) => onSuccess(0, 0, 22, 22),
    }),
  });
  const sheet = () => screen.findHostByTestId('walkthrough-caption-sheet');
  try {
    expect(screen.findHostByTestId('walkthrough-caption-marker-A')).not.toBeNull();
    expect(screen.findHostByTestId('walkthrough-caption-marker-B')).toBeNull();
    expect(screen.getTextContent()).not.toContain('Label 100');
    if (entryPoint === 'list') {
      await screen.pressByTestIdAsync('walkthrough-caption-B');
    } else {
      await screen.pressByTestIdAsync('walkthrough-caption-marker-A');
      expect(screen.getTextContent(sheet()!)).toContain(captions[0].text);
      const next = sheet()!.findAll(node =>
        typeof node.type === 'string' && node.props.accessibilityLabel === 'walkthrough.explain.nextCaption',
      )[0];
      await pressTestInstanceAsync(next, 'Next caption');
    }
    expect(screen.findHostByTestId('walkthrough-caption-marker-B')).not.toBeNull();
    expect(sheet()).not.toBeNull();
    expect(screen.getTextContent(sheet()!)).toContain(captions[1].text);
  } finally {
    await screen.unmount();
    recycler.windowed = false;
    storage.setState({ settings });
  }
});

it('lets Files Find reveal a folded match after closing the caption sheet', async () => {
  const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
  const { Popover } = await import('@/components/ui/popover');
  const reading = buildWalkthroughReading({ comparison: COMPARISON, walkthrough: { state: 'complete', value: WALKTHROUGH },
    analysis: null, reviewed: null });
  const settings = storage.getState().settings;
  storage.setState({ settings: { ...settings, filesDiffFoldingEnabled: true } });
  const focus = createWalkthroughCaptionFocus();
  const diffStateSource = createChangedFilesReviewDiffStateSource();
  diffStateSource.setDiffState(PATH, { status: 'loaded', diff: DIFF, error: null });
  const find = createChangedFilesReviewFind();
  const themed = createThemeFixture();
  const file = (targetLineId?: string) => <ChangedFilesReviewDiffBlock theme={themed} sessionId="captions-session"
    snapshotSignature="saved" filePath={PATH} diffStateSource={diffStateSource} reviewCommentsEnabled={false} reviewCommentDrafts={[]}
    findModel={find} findActive={find.getSnapshot().open} scrollToLineId={targetLineId}
    hunkNotes={{ placement: 'inline', columnWidth: 0, render: () => null,
      lineCaptions: (path, diff, render) => <WalkthroughCaptionLane path={path} unifiedDiff={diff} focus={focus}
        captions={reading.captionsByPath.get(path)!}>{render}</WalkthroughCaptionLane> }} />;
  let target: string | undefined;
  const disconnect = find.connect({ paths: [PATH], diffStateSource, reveal: (match) => { target = match?.lineId; } });
  const screen = await renderScreen(file(), {
    createNodeMock: () => ({
      focus: () => {}, scrollIntoView: () => {},
      measure: (callback: (...values: number[]) => void) => callback(0, 0, 22, 22, 0, 0),
      measureInWindow: (callback: (...values: number[]) => void) => callback(0, 0, 22, 22),
      measureLayout: (_relative: unknown, onSuccess: (...values: number[]) => void) => onSuccess(0, 0, 22, 22),
    }),
  });
  const viewer = () => screen.findAllByType(DiffViewer).find(candidate => candidate.props.filePath === PATH)!;
  try {
    await screen.pressByTestIdAsync('walkthrough-caption-marker-A');
    await act(async () => {
      screen.findHostByTestId('walkthrough-caption-sheet')!.props.onLayout({ nativeEvent: { layout: { height: 312 } } });
    });
    expect(viewer().props.scrollToLineId).toBeTruthy();
    await act(async () => {
      screen.findAllByType(Popover).find(popover => popover.props.phonePresentation === 'sheet')!.props.onRequestClose();
    });
    expect(screen.getTextContent()).not.toContain(foldedPassage);
    await act(async () => { find.open(); find.setQuery(foldedPassage); });
    expect(target).toBeTruthy();
    await screen.update(file(target));
    expect(viewer().props.scrollToLineId).toBe(target);
    expect(screen.getTextContent()).toContain(foldedPassage);
  } finally {
    disconnect();
    await screen.unmount();
    storage.setState({ settings });
  }
});

it('on a phone, a caption among the last lines still clears the sheet: the scroller gets the sheet\u2019s room until it closes', async () => {
  const { Popover } = await import('@/components/ui/popover');
  const reading = buildWalkthroughReading({ comparison: COMPARISON, walkthrough: { state: 'complete', value: WALKTHROUGH },
    analysis: null, reviewed: null });
  // The page's scroller is at its end when the caption's line is one of the last: the host layout boundary gives
  // every mounted node a real element inside a scrolled page, so the room the sheet needs is observable on it.
  const scroller = document.createElement('div');
  scroller.style.overflowY = 'auto';
  Object.defineProperty(scroller, 'clientHeight', { value: 844 });
  Object.defineProperty(scroller, 'scrollHeight', { value: 2000 });
  document.body.appendChild(scroller);
  const screen = await renderScreen(<WalkthroughView reading={reading} scopeLabel="Pending changes" layout="phone" />, {
    createNodeMock: () => {
      const node = document.createElement('div');
      scroller.appendChild(node);
      return Object.assign(node, {
        measure: (callback: (...values: number[]) => void) => callback(0, 0, 22, 22, 0, 0),
        measureInWindow: (callback: (...values: number[]) => void) => callback(0, 0, 22, 22),
        measureLayout: (_relative: unknown, onSuccess: (...values: number[]) => void) => onSuccess(0, 0, 22, 22),
      });
    },
  });
  await vi.waitFor(() => expect(screen.findByTestId('walkthrough-caption-marker-A')).not.toBeNull());
  expect(scroller.style.paddingBottom).toBe('');
  await screen.pressByTestIdAsync('walkthrough-caption-marker-A');
  await vi.waitFor(() => expect(screen.findHostByTestId('walkthrough-caption-sheet')).not.toBeNull());
  // The sheet lays out at its measured height.
  await act(async () => {
    screen.findHostByTestId('walkthrough-caption-sheet')!.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 312 } } });
  });
  await vi.waitFor(() => expect(scroller.style.paddingBottom).toBe('312px'));
  // Closing the sheet gives the room back.
  await act(async () => {
    screen.findAllByType(Popover).find((popover) => popover.props.phonePresentation === 'sheet')!.props.onRequestClose();
  });
  await vi.waitFor(() => expect(screen.findByTestId('walkthrough-caption-sheet')).toBeNull());
  expect(scroller.style.paddingBottom).toBe('');
  scroller.remove();
});
