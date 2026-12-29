import * as React from 'react';
import { act } from 'react-test-renderer';
import { buildScmReviewScopeId } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { ScmReviewedMarksRecordSchema } from '@happier-dev/protocol/scm/reviewedMarks';
import { DiffHunkRow } from '@/components/ui/code/diff/hunks/DiffHunkRow';
import { ReviewBar } from '@/components/workspaces/scm/review/hunkReview/ReviewBar';
import { useHunkReviewController } from '@/components/workspaces/scm/review/hunkReview/useHunkReviewController';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { DiffHunkRowRegistryContext } from '@/components/ui/code/diff/hunks/diffHunkReadingLine';
import { useDiffHunkTable } from '@/components/ui/code/diff/hunks/useDiffHunkTable';
import type { FileChangesDiffSurface } from './FileChangesRegions';
import type { FileChangesReview } from './useFileChangesReview';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
  const { createReactNativeNativeMock } =
    await import('@/dev/testkit/mocks/reactNative');
  const dimensions = { width: 390, height: 844, scale: 3, fontScale: 1 };
  return createReactNativeNativeMock(
    { platformOS: 'ios' },
    {
      useWindowDimensions: () => dimensions,
      Dimensions: { get: () => dimensions },
    },
  );
});
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock().module;
});
// The device class is a platform adapter boundary; these cases are a phone.
vi.mock('@/utils/platform/responsive', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/utils/platform/responsive')>();
  return { ...actual, useDeviceType: () => 'phone' as const };
});

import { FileChangesBody } from './FileChangesRegions';

const scope = { serverId: 's1', machineId: 'm1', rootPath: '/repo' };
const noop = () => {};

/** A ready review of a file with two text changes, not live and not captured (so no bytes are fetched). */
function readyReview(): FileChangesReview {
  const units = [{ key: 'u1' }, { key: 'u2' }];
  const review = {
    changesScope: { kind: 'workingTree' },
    scopeKind: 'workingTree',
    scopeTabs: [],
    selectScope: noop,
    turnNumber: null,
    status: 'ready',
    error: null,
    unifiedDiff:
      'diff --git a/logo.svg b/logo.svg\n@@ -1 +1 @@\n-<svg/>\n+<svg width="2"/>\n',
    capturedFile: null,
    comparison: null,
    live: false,
    controller: {
      strip: {
        current: 1,
        total: 2,
        fileComplete: false,
        nextFile: null,
        filesLeft: 0,
        canKeepAll: true,
      },
      previous: noop,
      next: noop,
      keepCurrentAndAdvance: noop,
      discardCurrent: noop,
      nextFile: noop,
      followReadingLine: noop,
      // The arrival default: the first change (the viewer has reported its rows).
      revealHunk: { key: 'u1' },
      currentHunk: null,
      reviewUnits: units,
    },
    hunks: { stateOf: () => 'pending' },
    reviewUnits: units,
    scrollToLineId: 'line-2',
    keyboard: { next: noop, previous: noop },
    discardDisabledReason: null,
  };
  return review as unknown as FileChangesReview;
}

function RegistryProbe() {
  const registry = React.useContext(DiffHunkRowRegistryContext);
  return React.createElement('RegistryProbe', {
    testID: 'registry-probe',
    provided: registry !== null,
  });
}

/** Rendered host nodes with this testID (a composite passes its testID down, so it would count twice). */
function hostsWith(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
  return screen.tree.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);
}

async function renderBody(filePath: string) {
  const surfaces: FileChangesDiffSurface[] = [];
  const screen = await renderScreen(
    <InjectedAuthProvider credentials={null}>
      <FileChangesBody
        review={readyReview()}
        keyboardActive={false}
        image={{ scope, filePath }}
      >
        {(surface) => {
          surfaces.push(surface);
          // The page's diff draws its leading content inside its own scroller, above the first line.
          return <>{surface.leadingContent}<RegistryProbe /></>;
        }}
      </FileChangesBody>
    </InjectedAuthProvider>,
  );
  return { screen, surfaces };
}

describe('FileChangesBody on a phone (P5 RV1)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('an SVG change shows the image compare and its text changes in the one common text region', async () => {
    const { screen, surfaces } = await renderBody('assets/logo.svg');
    try {
      expect(
        hostsWith(screen, 'file-changes-image-compare'),
      ).toHaveLength(1);
      // The text changes get the same review bar, reading-line registry and scroll tracking as a text file.
      expect(
        hostsWith(screen, 'file-review-bar'),
      ).toHaveLength(1);
      expect(
        screen.tree.findByProps({ testID: 'registry-probe' }).props.provided,
      ).toBe(true);
      expect(surfaces.at(-1)?.onScroll).toEqual(expect.any(Function));
      // One page scroll: the image compare leads the diff inside the diff's scroller, not above it.
      expect(surfaces.at(-1)?.leadingContent).toBeTruthy();
      // It opens at the compare: the first change's arrival reveal waits until the review moves.
      expect(surfaces.at(-1)?.scrollToLineId).toBeUndefined();
    } finally {
      await screen.unmount();
    }
  });

  it.each([null, 'Computer unavailable'])('uses the owner’s Keep availability on the phone bar (%s)', async (unavailableReason) => {
    const patch = '@@ -1,5 +1,5 @@\n-one\n+ONE\n a\n-two\n+TWO\n b\n-three\n+THREE\n';
    const filePath = 'a.ts';
    const root = '/repo';
    const top = [20, 320, 620];
    let renderedHunks: ReturnType<typeof useDiffHunkTable>['hunks'] = [];
    const record = ScmReviewedMarksRecordSchema.parse({
      v: 1, scopeId: buildScmReviewScopeId({ source: { kind: 'workingTree' }, repositoryRootPath: root }), reviewedChangeKeys: [],
    });
    let surfaces: FileChangesDiffSurface | undefined;
    let controller: ReturnType<typeof useHunkReviewController> | undefined;
    function MountedChanges({ surface }: { surface: FileChangesDiffSurface }) {
      const { hunks } = useDiffHunkTable({ mode: 'unified', filePath, unifiedDiff: surface.unifiedDiff,
        hunks: surface.hunks, reviewUnits: surface.reviewUnits });
      renderedHunks = hunks;
      const numbering = surface.hunks?.numbering;
      if (!numbering) throw new Error('Review numbering is unavailable');
      const review = { ...surface.hunks, numbering };
      return hunks.map(hunk => <DiffHunkRow key={hunk.key} hunk={hunk} review={review} />);
    }
    function Review() {
      const [kept, setKept] = React.useState<readonly string[]>([]);
      controller = useHunkReviewController({
        source: { kind: 'live', root }, path: filePath, unifiedDiff: patch, host: null, serverId: null,
        marks: { record: { ...record, reviewedChangeKeys: [...kept] }, pending: false, unavailableReason,
          setReviewed: noop, clear: noop, setReviewedKeys: (keys, reviewed) => {
            setKept(current => reviewed ? [...current, ...keys] : current.filter(key => !keys.includes(key)));
          } },
      });
      const numbering = controller.hunks.numbering;
      if (!numbering) throw new Error('Review numbering is unavailable');
      const hunks = { ...controller.hunks, numbering };
      return <FileChangesBody keyboardActive={false}
        review={{ ...readyReview(), unifiedDiff: patch, controller, reviewUnits: controller.reviewUnits, hunks }}>
        {surface => {
          surfaces = surface;
          return <MountedChanges surface={surface} />;
        }}
      </FileChangesBody>;
    }
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><Review /></InjectedAuthProvider>, {
      createNodeMock: node => {
        if (typeof node.props.onTouchStart === 'function') {
          return { measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, 0, 390, 600) };
        }
        const match = /^diff-hunk-row-(\d+)$/.exec(String(node.props.testID ?? ''));
        return match
          ? { measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, top[Number(match[1])]!, 390, 40) }
          : null;
      },
    });
    try {
      await screen.pressByTestIdAsync('review-bar-next');
      expect(screen.findByType(ReviewBar).props.current).toBe(2);

      // A geometry update and scroll from the reveal itself must leave Next's target in place.
      top[1] = 120;
      top[2] = 170;
      await act(async () => surfaces!.onScroll!());
      expect(screen.findByType(ReviewBar).props.current).toBe(2);

      top[2] = 420;
      const body = screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.onTouchStart === 'function')[0]!;
      await act(async () => body.props.onTouchStart());
      top[2] = 170;
      await act(async () => surfaces!.onScroll!());
      const shownChange = screen.findByType(ReviewBar).props.current;
      if (unavailableReason) {
        expect(hostsWith(screen, 'review-bar-keep').some(button => button.props.accessibilityState?.disabled)).toBe(true);
        expect(renderedHunks.map(hunk => controller!.hunks.stateOf!(hunk))).toEqual(['open', 'open', 'open']);
        return;
      }
      await screen.pressByTestIdAsync('review-bar-keep');
      expect({ shownChange, marks: renderedHunks.map(hunk => controller!.hunks.stateOf!(hunk)) })
        .toEqual({ shownChange: 3, marks: ['open', 'open', 'kept'] });
    } finally { await screen.unmount(); }
  });

  it('a bitmap image change stays image-only', async () => {
    const { screen, surfaces } = await renderBody('assets/hero.png');
    try {
      expect(
        hostsWith(screen, 'file-changes-image-compare'),
      ).toHaveLength(1);
      expect(
        hostsWith(screen, 'file-review-bar'),
      ).toHaveLength(0);
      expect(surfaces).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });
});
