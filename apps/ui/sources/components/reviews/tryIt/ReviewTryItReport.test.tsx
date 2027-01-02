// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BulkTransferFileDestination } from '@/sync/domains/transfers/runtime/transferRuntime';
import type { ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildReviewBeforeAfterFixture, buildReviewTryItReportFixture, buildReviewTryItRetriedFixture, REVIEW_COMPARISON_FIXTURE } from '@/dev/testkit/fixtures/reviewTryIt';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { Modal } from '@/modal';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { formatRunDuration } from '@/components/projects/projectSetup/projectScriptPresentation';

const video = vi.hoisted(() => ({ time: 0, playing: false, uris: [] as string[], files: [] as string[], mounts: 0, rate: 1,
  /** Addresses this device can't decode. */
  undecodable: new Set<string>() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal<typeof import('@/components/ui/popover/Popover')>));
// The decoder is the platform's.
// The big view closes after its way back has landed.
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock({ settleTimingCallbacks: true, reactiveReactions: true }));
vi.mock('expo-video', async () => {
  const React = await import('react');
  return {
    VideoView: (props: Record<string, unknown>) => React.createElement('VideoView', props),
    useVideoPlayer: (uri: string) => React.useMemo(() => {
      video.uris.push(uri);
      video.mounts += 1;
      return {
        status: video.undecodable.has(uri) ? 'error' : 'readyToPlay', duration: 192,
        get currentTime() { return video.time; }, set currentTime(value: number) { video.time = value; },
        get playbackRate() { return video.rate; }, set playbackRate(value: number) { video.rate = value; },
        play: () => { video.playing = true; }, pause: () => { video.playing = false; },
        addListener: () => ({ remove: () => {} }),
      };
    }, [uri]),
  };
});
// Reading one frame is the decoder's too: its address names the clip and the moment.
vi.mock('@/components/workspaces/files/file/videoFrameAccess', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/workspaces/files/file/videoFrameAccess')>(),
  withVideoFrameSource: async (uri: string, read: (controls: unknown) => Promise<unknown>) => read({
    readFrame: async ({ timeSeconds, width = 1440 }: { timeSeconds: number; width?: number }) => ({ uri: `frame:${uri}@${timeSeconds}`, width, height: width * 0.625, timeSeconds }) }),
}));
// Home serves the tester's transcript; the Machine supplies the bytes for its referenced file.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority', () => ({
  readSessionSnapshotForAuthority: async () => ({ session: { encryptionMode: 'plain', metadata: { machineId: 'tester-machine', path: '/test' } } }),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope')>(),
  runWithServerRequestAuthorityForServerAccountScope: (
    { scope }: { scope: ServerAccountScopeLifetime['scope'] }, run: (authority: unknown) => unknown,
  ) => run({ scope, context: {}, request: async (path: string) => {
    const id = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
    return Response.json({ message: { id, localId: id, seq: 1, createdAt: 1, content: {
      t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Recording' }, meta: {
        happier: { v: 1, kind: 'session_media.v1', payload: { media: [{
          id, path: `.happier/uploads/${id.replace(':', '-')}.mp4`, name: 'recording.mp4', mediaKind: 'video',
          mimeType: 'video/mp4', category: 'tool-artifact', role: 'output', sizeBytes: 16, origin: { source: 'tool-output' },
        }] } },
      } },
    } } });
  } }),
}));
vi.mock('@/sync/domains/transfers/runtime/transferRuntime', async importOriginal => ({
  ...await importOriginal<typeof import('@/sync/domains/transfers/runtime/transferRuntime')>(),
  downloadDaemonWorkspaceFileToDestination: async ({ request, destination }: {
    request: { path: string }; destination: BulkTransferFileDestination;
  }) => {
    video.files.push(request.path);
    await destination.writeBytes(new Uint8Array(16));
    return { ok: true };
  },
}));

const { createPagePinnedBarSlot, PagePinnedBarHost, PagePinnedBarSlotContext } = await import('@/components/ui/layout/PagePinnedBarSlot');
const { ReviewTryItAdded } = await import('./ReviewTryItAdded');
const { ReviewTryItReport } = await import('./ReviewTryItReport');
const { projectTryItExpectations, projectTryItRound } = await import('./tryItReport');
type Props = React.ComponentProps<typeof ReviewTryItReport>;

const lifetime = { scope: { serverId: 'home', accountId: 'alice' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) } as unknown as ServerAccountScopeLifetime;
const tester = (rowId: string, name: string, report: ReviewTryItReportV1): Props['testers'][number] => ({ rowId, name, agentId: null, model: null, finishedAt: 1, report });
const props = (testers: Props['testers'], overrides: Partial<Props> = {}): Props => ({
  title: 'Add saved filters', testers, findings: [], focus: null, isActive: true, lifetime, code: null,
  onDecide: vi.fn(), onOpenFinding: vi.fn(), onClose: vi.fn(), ...overrides,
});
/** The browser's own layout: the stage gets its width. */
const layout = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
  await act(async () => { screen.findHostByTestId('review-try-it:stage')?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 590, height: 369 } } }); });
};
type Compare = NonNullable<Props['compare']>;
type BeforeAfter = ReturnType<typeof buildReviewBeforeAfterFixture>;
const beforeAfter = (missing: NonNullable<Parameters<typeof buildReviewBeforeAfterFixture>[1]>['missing'] = {}, state: NonNullable<Parameters<typeof buildReviewBeforeAfterFixture>[1]>['state'] = 'succeeded') =>
  buildReviewBeforeAfterFixture(buildReviewTryItReportFixture(), { missing, state });
const compareWith = (read: () => BeforeAfter, start: Compare['start'] = null): Compare => ({
  read: vi.fn(async () => ({ ok: true as const, value: read() })), start, readFilm: vi.fn(async () => new Uint8Array(16)) });
const compared = (report = buildReviewTryItReportFixture()): ReviewTryItReportV1 => ({ ...report, comparison: REVIEW_COMPARISON_FIXTURE });
/** The report with whatever it opens over itself. */
async function renderWithBigView(report: Props, wrap = (page: React.ReactElement) => page) {
  const shown = new Map<string, { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> }>();
  let redraw = () => {};
  const show = vi.spyOn(Modal, 'show').mockImplementation(config => { shown.set('big', config as never); redraw(); return 'big'; });
  const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => { shown.delete('big'); redraw(); });
  function Page() {
    const [, draw] = React.useReducer((count: number) => count + 1, 0);
    redraw = draw;
    const big = shown.get('big');
    return <><ReviewTryItReport {...report} />{big ? <big.component {...big.props} onClose={() => {}} /> : null}</>;
  }
  const screen = await renderScreen(wrap(<Page />));
  return { screen, dispose: () => { show.mockRestore(); hide.mockRestore(); } };
}
const pictureOf = (screen: Awaited<ReturnType<typeof renderScreen>>, side: 'before' | 'after') =>
  screen.findAll(node => node.props.testID === `image-compare-${side}` && typeof node.props.uri === 'string').at(-1)?.props.uri as string | undefined;
/** The places of both pictures get their width. */
const layoutCompared = (screen: Awaited<ReturnType<typeof renderScreen>>) => act(async () => {
  for (const node of screen.findAll(item => typeof item.type === 'string' && item.props.testID === 'review-try-it:compare-stage')) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 506, height: 316 } } });
});
const isSelected = (screen: Awaited<ReturnType<typeof renderScreen>>, step: string) => {
  const host = screen.findHostByTestId(`review-try-it:step:${step}`);
  return host?.props['aria-current'] === true || host?.props['aria-current'] === 'true';
};

beforeEach(() => {
  video.time = 0; video.playing = false; video.uris = []; video.files = []; video.mounts = 0; video.rate = 1; video.undecodable.clear();
  let nextUrl = 0;
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return `blob:test-${++nextUrl}`; }
    static revokeObjectURL() {}
  });
});
afterEach(async () => { await standardCleanup(); setReducedMotionPreferenceOverride(null); vi.unstubAllGlobals(); });

it('names unreadable map pages alongside the Review report', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([])}
    featureRead={{ issue: { unreadable: 2, unreadableFiles: ['missing.md', 'broken.md'] }, retry: () => {}, retrying: false }} />);
  expect(screen.getTextContent()).toContain('2 files');
  expect(screen.getTextContent()).toContain('missing.md');
  expect(screen.getTextContent()).toContain('broken.md');
});

it('opens standing at the first failure, with its result under the recording', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())])} />);
  await layout(screen);
  await vi.waitFor(() => expect(video.time).toBe(124));
  expect(video.playing).toBe(false);
  expect(isSelected(screen, 'rename-4')).toBe(true);
  expect(screen.getTextContent()).toContain('All 1,284 transactions. Both filter chips are gone.');
});

it('opens at the step a finding names, and a reload of the same address opens it again', async () => {
  const focus: Props['focus'] = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'delete', stepId: 'delete-1', targetId: 'desktop', occurrence: 1, attempt: 1 };
  for (let load = 0; load < 2; load += 1) {
    video.time = 0;
    const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())], { focus })} />);
    await layout(screen);
    const chapter = buildReviewTryItReportFixture().recordings[0]!.chapters.find(item => item.chapterId === 'desktop:delete:0')!;
    await vi.waitFor(() => expect(video.time).toBe(chapter.endOffsetMs / 1000));
    expect(isSelected(screen, 'delete-1')).toBe(true);
    await screen.unmount();
  }
});

const withDecidingStill = (change: { stillOffsetMs: number } | { actionKind: 'click' }): ReviewTryItReportV1 => {
  const report = buildReviewTryItReportFixture({ checked: ['rename-4'] });
  return { ...report, recordings: report.recordings.map(film => ({ ...film,
    chapters: film.chapters.map(chapter => chapter.endOffsetMs === 124_000 ? { ...chapter, ...change } : chapter) })) };
};
/** The pictures in the outline, by the time in the recording they were read at. */
const outlinePictures = (screen: Awaited<ReturnType<typeof renderScreen>>) => [...new Set(screen.findByTestId('review-try-it:outline')!
  .findAll(node => typeof node.props.source?.uri === 'string').map(node => Number(/@([\d.]+)$/.exec(node.props.source.uri)?.[1])))];

it('pictures an expectation by what its deciding check saw, never by the end of that step or by another check', async () => {
  const focus: Props['focus'] = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'delete', stepId: 'delete-1', targetId: 'desktop', occurrence: 1, attempt: 1 };
  const seen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', withDecidingStill({ stillOffsetMs: 121_500 }))], { focus })} />);
  await layout(seen);
  await vi.waitFor(() => expect(outlinePictures(seen)).toContain(121.5));
  expect(outlinePictures(seen)).not.toContain(124);
  await seen.unmount();

  const unseen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', withDecidingStill({ actionKind: 'click' }))], { focus })} />);
  await layout(unseen);
  await vi.waitFor(() => expect(outlinePictures(unseen).length).toBeGreaterThan(0));
  expect(outlinePictures(unseen)).not.toContain(124);
});

it('plays a pressed step from just before it, and only stands there with reduced motion', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())])} />);
  await layout(screen);
  await vi.waitFor(() => expect(video.time).toBe(124));
  await screen.pressByTestIdAsync('review-try-it:step:rename-2');
  expect(video.playing).toBe(true);
  expect(video.time).toBe(60);
  await act(async () => { setReducedMotionPreferenceOverride(true); });
  await screen.pressByTestIdAsync('review-try-it:step:rename-3');
  expect(video.playing).toBe(false);
  expect(video.time).toBe(70);
});

/** Each line of the grid as it's read out: a result's name, or that the size was left out. */
const readGrid = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
  const grid = screen.findHostByTestId('review-try-it:grid')!;
  const hosts = (role: string, within = grid) => within.findAll(node => typeof node.type === 'string' && node.props.role === role);
  return { sizes: hosts('columnheader').length, lines: hosts('row').slice(1).map(row => hosts('cell', row)
    .map(cell => cell.findAll(node => typeof node.type === 'string' && typeof node.props.accessibilityLabel === 'string').at(-1)?.props.accessibilityLabel
      ?? cell.findAll(node => typeof node.type === 'string' && typeof node.props['aria-label'] === 'string').at(-1)?.props['aria-label'])) };
};

it('shows what each size did with each expectation, and reads no recording for it', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ sizes: true }))])} />);
  await layout(screen);
  await vi.waitFor(() => expect(video.uris).toHaveLength(1));
  await screen.pressByTestIdAsync('review-try-it:view:grid');
  const files = video.files.length;
  expect(screen.findHostByTestId('review-try-it:stage')).toBeNull();
  const { lines, sizes } = readGrid(screen);
  expect(sizes).toBe(3);
  expect(lines).toContainEqual(['Passed, Nothing is cut off at this size, Desktop, at 2:40', 'Failed, Nothing is cut off at this size, Tablet, at 2:37', 'Passed, Nothing is cut off at this size, Phone, at 2:39']);
  const deletes = lines.find(line => line.at(-1)?.startsWith('Not tried'))!;
  expect(deletes).toHaveLength(3);
  expect(deletes[0]).toMatch(/^Passed, .+, Desktop, at /);
  expect(lines).toHaveLength(4);
  expect(video.files).toHaveLength(files);
});

it('plays a pressed result on its own size', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ sizes: true }))])} />);
  await layout(screen);
  await screen.pressByTestIdAsync('review-try-it:view:grid');
  await screen.pressByTestIdAsync('review-try-it:grid:fits:phone');
  expect(screen.findHostByTestId('review-try-it:grid')).toBeNull();
  await layout(screen);
  await vi.waitFor(() => expect(video.playing).toBe(true));
  expect(video.files.at(-1)).toBe('.happier/uploads/recording-1-phone.mp4');
  expect(video.time).toBe(157);
  expect(isSelected(screen, 'fits-2')).toBe(true);
});

it('keeps to what the chosen size tried', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ sizes: true }))])} />);
  await layout(screen);
  const deletion = buildReviewTryItReportFixture({ sizes: true }).scenarios.find(item => item.scenarioId === 'delete')!.title;
  await screen.pressByTestIdAsync('review-try-it:target:desktop');
  expect(screen.getTextContent()).toContain(deletion);
  await screen.pressByTestIdAsync('review-try-it:target:phone');
  expect(screen.getTextContent()).not.toContain(deletion);
});

it('has neither a grid nor sizes to choose for a try at one size', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())])} />);
  await layout(screen);
  expect(screen.findHostByTestId('review-try-it:view:grid')).toBeNull();
  expect(screen.findHostByTestId('review-try-it:target:desktop')).toBeNull();
  expect(screen.findHostByTestId('review-try-it:grid')).toBeNull();
});

it('keeps two testers’ results and recordings apart, and says that they disagree', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([
    tester('qa', 'QA', buildReviewTryItReportFixture({ recordingId: 'first' })),
    tester('codex', 'Codex', buildReviewTryItReportFixture({ story: 'passed', recordingId: 'second' })),
  ])} />);
  await layout(screen);
  await vi.waitFor(() => expect(video.uris).toHaveLength(1));
  expect(screen.getTextContent()).toContain('All 1,284 transactions. Both filter chips are gone.');
  expect(screen.getTextContent()).toContain('6 transactions, with both filter chips');
  await screen.pressByTestIdAsync('review-try-it:tester:codex');
  await vi.waitFor(() => expect(video.uris).toHaveLength(2));
  expect(video.files).toEqual(['.happier/uploads/first-desktop.mp4', '.happier/uploads/second-desktop.mp4']);
  // The same expectation stays open, now with the other tester's result.
  expect(isSelected(screen, 'rename-5')).toBe(true);
  expect(screen.findHostByTestId('review-try-it:step-panel')).not.toBeNull();
});

it.each(['passed', 'failed'] as const)('compares the open attempt when the other tester’s latest verdict is %s', async latestVerdict => {
  const report = buildReviewTryItReportFixture();
  const first = report.steps.find(step => step.stepId === 'rename-4')!;
  const answer = (attempt: number, verdict: 'passed' | 'failed', observed: string) => ({ ...first, attempt, verdict, observed, moments: [] });
  const withAnswers = (steps: ReviewTryItReportV1['steps']): ReviewTryItReportV1 => ({ ...report, steps, recordings: [] });
  const testers = [
    tester('qa', 'QA', withAnswers([answer(1, 'passed', 'QA first answer'), answer(2, 'passed', 'QA latest answer')])),
    tester('second', 'Second', withAnswers([answer(1, 'failed', 'Second first answer'), answer(2, latestVerdict, 'Second latest answer')])),
    tester('third', 'Third', withAnswers([answer(2, latestVerdict, 'Third latest answer')])),
  ];
  const focus: Props['focus'] = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: first.scenarioId,
    stepId: first.stepId, targetId: first.targetId, occurrence: first.occurrence, attempt: 2 };
  const screen = await renderScreen(<ReviewTryItReport {...props(testers, { focus })} />);
  expect(screen.getTextContent()).toContain('QA latest answer');
  if (latestVerdict === 'failed') expect(screen.getTextContent()).toContain('Second latest answer');

  await screen.pressByTestIdAsync('review-try-it:attempt:1');
  const text = screen.getTextContent();
  expect(text).toContain('QA first answer');
  expect(text).not.toContain('Second latest answer');
  expect(text).not.toContain('Third latest answer');
  expect(text).toContain('Second first answer');
});

it('uses each tester’s latest answer until an older attempt is opened', async () => {
  const report = buildReviewTryItReportFixture();
  const first = report.steps.find(step => step.stepId === 'rename-4')!;
  const answer = (attempt: number, verdict: 'passed' | 'failed', observed: string) => ({ ...first, attempt, verdict, observed, moments: [] });
  const withAnswers = (steps: ReviewTryItReportV1['steps']): ReviewTryItReportV1 => ({ ...report, steps, recordings: [] });
  const testers = [
    tester('qa', 'QA', withAnswers([answer(1, 'failed', 'QA first failure'), answer(2, 'failed', 'QA latest failure')])),
    tester('second', 'Second', withAnswers([answer(1, 'passed', 'Second only answer')])),
  ];
  const focus: Props['focus'] = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: first.scenarioId,
    stepId: first.stepId, targetId: first.targetId, occurrence: first.occurrence, attempt: 2 };
  const screen = await renderScreen(<ReviewTryItReport {...props(testers, { focus })} />);
  expect(screen.getTextContent()).toContain('QA latest failure');
  expect(screen.getTextContent()).toContain('Second only answer');

  await screen.pressByTestIdAsync('review-try-it:attempt:1');
  const text = screen.getTextContent();
  expect(text).toContain('QA first failure');
  expect(text).not.toContain('QA latest failure');
  expect(text).toContain('Second only answer');
});

it('says that one tester’s clip can’t be played, and still plays the other’s', async () => {
  video.undecodable.add('blob:test-1');
  const screen = await renderScreen(<ReviewTryItReport {...props([
    tester('qa', 'QA', buildReviewTryItReportFixture({ recordingId: 'first' })),
    tester('codex', 'Codex', buildReviewTryItReportFixture({ story: 'passed', recordingId: 'second' })),
  ])} />);
  await layout(screen);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:recording-failed')).not.toBeNull());
  await screen.pressByTestIdAsync('review-try-it:tester:codex');
  await vi.waitFor(() => expect(video.uris).toContain('blob:test-2'));
  expect(screen.findHostByTestId('review-try-it:recording-failed')).toBeNull();
  await screen.pressByTestIdAsync('review-try-it:play');
  expect(video.playing).toBe(true);
  await screen.unmount();
});

it('shows every result without a recording, and never a player', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ recording: 'unavailable' }))])} />);
  expect(screen.findHostByTestId('review-try-it:no-recording')).not.toBeNull();
  expect(screen.findHostByTestId('review-try-it:play')).toBeNull();
  expect(screen.getTextContent()).toContain('The renamed filter still shows its 6 transactions');
  await screen.pressByTestIdAsync('review-try-it:step:rename-5');
  expect(screen.getTextContent()).toContain('Still all 1,284');
  expect(video.mounts).toBe(0);
});

it.each([
  ['media_persistence_failed', () => t('workflowSuites.recording.notSaved')],
  ['retention_limit', () => t('workflowSuites.recording.noStorage')],
  ['capture_failed', () => t('workflowSuites.recording.couldNotRecord')],
  ['session_closed', () => t('workflowSuites.recording.cutShort')],
  ['policy_revoked', () => `${t('reviewWalkthrough.detail.tryIt.noRecording')} · ${t('browserRecording.status.stoppedForPrivacy')}`],
  ['user_discarded', () => t('reviewWalkthrough.detail.tryIt.noRecording')],
  [undefined, () => t('reviewWalkthrough.detail.tryIt.noRecording')],
] as const)('says why there is nothing to play (%s)', async (outcomeReason, words) => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ recording: 'unavailable', outcomeReason }))])} />);
  expect(screen.getTextContent(screen.findHostByTestId('review-try-it:no-recording')!)).toBe(words());
  await screen.unmount();
});

it.each([
  ['session_closed', () => t('browserRecording.status.endedWithSource')],
  ['policy_revoked', () => t('browserRecording.status.stoppedForPrivacy')],
  [undefined, (): string => ''],
] as const)('says why a recording stops early, at a step past its end and at one it shows (%s)', async (outcomeReason, words) => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ recording: 'partial', outcomeReason }))])} />);
  await layout(screen);
  const line = () => screen.getTextContent(screen.findHostByTestId('review-try-it:partial-recording')!);
  const stops = t('reviewWalkthrough.detail.tryIt.partialRecording', { time: '1:12' });
  expect(line()).toBe(`${stops} ${words()}`.trim());
  await screen.pressByTestIdAsync('review-try-it:step:rename-1');
  expect(line()).toBe(`${stops} ${words()}`.trim());
  await screen.unmount();
});

it('shows no recording for a check that ran after capture ended and still plays an earlier step', async () => {
  const report = compared(buildReviewTryItReportFixture({ recording: 'partial', checked: ['rename-4'] }));
  const compare = compareWith(() => buildReviewBeforeAfterFixture(report));
  const { screen, dispose } = await renderWithBigView(props([tester('qa', 'QA', report)], { compare }));
  try {
    await layout(screen);
    expect(isSelected(screen, 'rename-4')).toBe(true);
    expect(screen.findHostByTestId('review-try-it:no-recording')).not.toBeNull();
    expect(video.mounts).toBe(0);
    await screen.pressByTestIdAsync('review-try-it:compare');
    await layoutCompared(screen);
    await vi.waitFor(() => expect(pictureOf(screen, 'before')).toMatch(/@7\.5$/));
    expect(pictureOf(screen, 'after')).toBeUndefined();
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.compare.noPicture'));
    await screen.pressByTestIdAsync('review-try-it:step:rename-1');
    await vi.waitFor(() => expect(pictureOf(screen, 'after')).toMatch(/@53$/));
  } finally { dispose(); }
});

it('keeps the big view’s note and steps when the chosen check ran after capture ended', async () => {
  const report = buildReviewTryItReportFixture({ recording: 'partial', checked: ['rename-4'] });
  const { screen, dispose } = await renderWithBigView(props([tester('qa', 'QA', report)]));
  const shown = (testID: string) => screen.findAll(node => typeof node.type === 'string' && node.props.testID === testID).length;
  const rows = (step: string) => screen.findAll(node => node.props.testID === `review-try-it:step:${step}` && typeof node.props.onPress === 'function');
  try {
    await act(async () => { rows('rename-1').at(-1)!.props.onPress(); });
    await layout(screen);
    await screen.pressByTestIdAsync('review-try-it:full-screen');
    await vi.waitFor(() => expect(shown('review-try-it:outline')).toBe(2));
    await act(async () => { rows('rename-4').at(-1)!.props.onPress(); });
    // The page and the big view over it.
    expect(shown('review-try-it:no-recording')).toBe(2);
    expect(shown('review-try-it:outline')).toBe(2);
    await act(async () => { rows('rename-1').at(-1)!.props.onPress(); });
    expect(shown('review-try-it:no-recording')).toBe(0);
  } finally { dispose(); }
});

it('stands at the end of a recording that stopped before the step, not at its start', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ recording: 'partial' }))])} />);
  await layout(screen);
  await vi.waitFor(() => expect(video.time).toBe(72));
  expect(screen.findHostByTestId('review-try-it:partial-recording')).not.toBeNull();
  await screen.pressByTestIdAsync('review-try-it:step:rename-1');
  expect(video.time).toBe(51);
  await screen.pressByTestIdAsync('review-try-it:step:rename-5');
  expect(video.time).toBe(72);
  expect(video.playing).toBe(false);
});

it('grows into a big view that has the recording at the same moment, and gives it back on closing', async () => {
  let shown!: Parameters<typeof Modal.show>[0];
  const show = vi.spyOn(Modal, 'show').mockImplementation(config => { shown = config; return 'big'; });
  const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
  setReducedMotionPreferenceOverride(true);
  try {
    let setBig!: (big: boolean) => void;
    const report = props([tester('qa', 'QA', buildReviewTryItReportFixture())]);
    function Page() {
      const [big, set] = React.useState(false);
      setBig = set;
      const Big = big ? shown.component : null;
      return <><ReviewTryItReport {...report} />{Big ? <Big {...shown.props} onClose={() => {}} /> : null}</>;
    }
    const screen = await renderScreen(<Page />);
    await layout(screen);
    await vi.waitFor(() => expect(video.time).toBe(124));
    await screen.pressByTestIdAsync('review-try-it:play');
    await screen.pressByTestIdAsync('review-try-it:full-screen');
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce());
    expect(video.playing).toBe(false);
    expect(shown.chrome).toMatchObject({ title: 'Add saved filters' });
    await act(async () => { setBig(true); });
    // Both cards draw the one state: the second step row belongs to the big view.
    const rows = () => screen.findAll(node => node.props.testID === 'review-try-it:step:rename-2' && typeof node.props.onPress === 'function');
    const inBig = rows().at(-1)!;
    await act(async () => { inBig.props.onPress(); });
    expect(isSelected(screen, 'rename-2')).toBe(true);
    // Escape is the big view's own way back, never the page's.
    expect(shown.onDismissRequest?.('shared')).toBe(false);
    expect(report.onClose).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(hide).toHaveBeenCalledWith('big'));
  } finally { show.mockRestore(); hide.mockRestore(); }
});

it('passes over the time nothing was tried, says so, and plays it when asked to', async () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', () => { frames.length = 0; });
  const tick = (seconds: number) => act(async () => { video.time = seconds; for (const run of frames.splice(0)) run(0); });
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())])} />);
  await layout(screen);
  await vi.waitFor(() => expect(video.time).toBe(124));
  // Between "Type" (1:10) and "Press Enter", which began at 1:48.
  expect(screen.findAllByTestId('review-try-it:idle-skipped')).not.toHaveLength(0);
  expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.idleSkipped', { duration: formatRunDuration(38_000) }));
  await screen.pressByTestIdAsync('review-try-it:play');
  await tick(69);
  expect(video.time).toBe(69);
  await tick(70.1);
  expect(video.time).toBe(108);
  await screen.pressByTestIdAsync('review-try-it:skip-idle');
  expect(screen.findHostByTestId('review-try-it:idle-skipped')).toBeNull();
  await tick(71);
  expect(video.time).toBe(71);
  // A pressed step plays whole, also into a pause.
  await screen.pressByTestIdAsync('review-try-it:skip-idle');
  await screen.pressByTestIdAsync('review-try-it:step:rename-3');
  await tick(71);
  expect(video.time).toBe(71);
});

it('changes the speed, and keeps it for the next recording', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([
    tester('qa', 'QA', buildReviewTryItReportFixture({ recordingId: 'first' })), tester('codex', 'Codex', buildReviewTryItReportFixture({ recordingId: 'second' })),
  ])} />);
  await layout(screen);
  await vi.waitFor(() => expect(video.time).toBe(124));
  await screen.pressByTestIdAsync('review-try-it:speed');
  expect(video.rate).toBe(1.5);
  video.rate = 1;
  await screen.pressByTestIdAsync('review-try-it:tester:codex');
  await vi.waitFor(() => expect(video.uris).toHaveLength(2));
  await vi.waitFor(() => expect(video.rate).toBe(1.5));
  await screen.pressByTestIdAsync('review-try-it:speed');
  await screen.pressByTestIdAsync('review-try-it:speed');
  expect(video.rate).toBe(1);
});

it('offers what was recorded before the step on screen, from its start', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ recording: 'partial' }))])} />);
  await layout(screen);
  await vi.waitFor(() => expect(video.time).toBe(72));
  expect(screen.findHostByTestId('review-try-it:play')).toBeNull();
  await screen.pressByTestIdAsync('review-try-it:watch');
  expect(video.time).toBe(0);
  expect(video.playing).toBe(true);
  expect(screen.findHostByTestId('review-try-it:play')).not.toBeNull();
});

it('says once on top, and quietly at each step, what is only the tester’s word', async () => {
  const report = buildReviewTryItReportFixture({ story: 'passed', recording: 'unavailable', checked: ['save-4', 'rename-5'] });
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', report)])} />);
  expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.leadPassedUnchecked', { names: 'QA', count: 11, total: 13 }));
  // The Browser checked the step on screen.
  expect(isSelected(screen, 'save-4')).toBe(true);
  expect(screen.findHostByTestId('review-try-it:only-told')).toBeNull();
  await screen.pressByTestIdAsync('review-try-it:step:save-3');
  expect(screen.findHostByTestId('review-try-it:only-told')).not.toBeNull();
});

it('marks a failure nobody but the tester checked, and nothing that wasn’t carried out or comes from an older report', async () => {
  const told = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ story: 'blocked', recording: 'unavailable', checked: [] }))])} />);
  expect(isSelected(told, 'share-2')).toBe(true);
  expect(told.findHostByTestId('review-try-it:only-told')).toBeNull();
  await told.pressByTestIdAsync('review-try-it:expectation:rename');
  expect(isSelected(told, 'rename-4')).toBe(true);
  expect(told.findHostByTestId('review-try-it:only-told')).not.toBeNull();
  await told.unmount();
  const older = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ story: 'passed', recording: 'unavailable' }))])} />);
  expect(older.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.leadPassed', { names: 'QA' }));
  expect(older.findHostByTestId('review-try-it:only-told')).toBeNull();
});

it('draws nothing again when the page around it renders', async () => {
  let reads = 0;
  const report = buildReviewTryItReportFixture();
  // Drawing the report reads whose it is.
  const testers = [{ ...tester('qa', 'QA', report), get rowId() { reads += 1; return 'qa'; } }];
  const stable = props(testers);
  let rerender!: () => void;
  function Page() {
    const [, bump] = React.useReducer((value: number) => value + 1, 0);
    rerender = bump;
    return <ReviewTryItReport {...stable} />;
  }
  await layout(await renderScreen(<Page />));
  await vi.waitFor(() => expect(video.time).toBe(124));
  const settled = reads;
  expect(settled).toBeGreaterThan(0);
  await act(async () => { rerender(); });
  expect(reads).toBe(settled);
});

it('leads from a failed step to its finding and its decision', async () => {
  const onDecide = vi.fn();
  const onOpenFinding = vi.fn();
  const step = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'rename', stepId: 'rename-4', targetId: 'desktop', occurrence: 1, attempt: 1 };
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())], { onDecide, onOpenFinding,
    findings: [{ rowId: 'finding', title: 'Renaming a saved filter shows all 1,284 transactions instead of its 6', decision: 'undecided', decidable: true, steps: [step] }] })} />);
  expect(screen.getTextContent()).toContain('Renaming a saved filter shows all 1,284 transactions instead of its 6');
  await screen.pressByTestIdAsync('review-try-it:open-finding');
  expect(onOpenFinding).toHaveBeenCalledWith('finding');
  await screen.pressByTestIdAsync('review-try-it:decision:accept');
  expect(onDecide).toHaveBeenCalledWith('finding', 'accept');
});

it('opens at what a person can clear before what has to be fixed, and keeps failures first in the outline', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ story: 'blocked' }))])} />);
  await layout(screen);
  await vi.waitFor(() => expect(video.time).toBe(172));
  expect(isSelected(screen, 'share-2')).toBe(true);
  expect(screen.findByTestId('review-try-it:lead')!.props.children).toContain('Shared filters show for teammates');
  const groups = screen.findByTestId('review-try-it:outline')!.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('review-try-it:group:'));
  expect(groups[0]!.props.testID).toBe('review-try-it:group:failed');
});

it('holds a phone’s decision in the page’s bottom bar, with the step’s other actions behind its menu and nothing twice', async () => {
  const onDecide = vi.fn();
  const onOpenFinding = vi.fn();
  const slot = createPagePinnedBarSlot();
  const step = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'rename', stepId: 'rename-4', targetId: 'desktop', occurrence: 1, attempt: 1 };
  const report = props([tester('qa', 'QA', buildReviewTryItReportFixture())], { onDecide, onOpenFinding, onKeepTest: vi.fn(),
    findings: [{ rowId: 'finding', title: 'Renaming shows everything', decision: 'undecided', decidable: true, steps: [step] }] });
  const screen = await renderScreen(<PagePinnedBarSlotContext.Provider value={slot}>
    <ReviewTryItReport {...report} />
    <PagePinnedBarHost slot={slot} testID="bar" />
  </PagePinnedBarSlotContext.Provider>);
  const inPanel = (id: string) => screen.findByTestId('review-try-it:step-panel')!.findAll(node => node.props.testID === id);
  for (const id of ['review-try-it:decision:accept', 'review-try-it:keep-test']) expect(inPanel(id)).toHaveLength(0);
  expect(screen.findByTestId('bar')!.findAll(node => node.props.testID === 'review-try-it:decision:accept')).not.toHaveLength(0);
  await screen.pressByTestIdAsync('review-try-it:decision:accept');
  expect(onDecide).toHaveBeenCalledWith('finding', 'accept');
  await screen.pressByTestIdAsync('review-try-it:more');
  expect(screen.findHostByTestId('review-try-it:keep-test')).not.toBeNull();
  // The way to the finding stands beside the step's name, and only there.
  const toFinding = screen.findAll(node => node.props?.testID === 'review-try-it:open-finding');
  expect(toFinding).not.toHaveLength(0);
  expect(inPanel('review-try-it:open-finding')).toHaveLength(toFinding.length);
  await screen.pressByTestIdAsync('review-try-it:open-finding');
  await vi.waitFor(() => expect(onOpenFinding).toHaveBeenCalledWith('finding'));
  // What works is kept as a test from the same bar, and nothing else is left for a menu.
  await screen.pressByTestIdAsync('review-try-it:expectation:save');
  expect(screen.findByTestId('bar')!.findAll(node => node.props.testID === 'review-try-it:keep-test')).not.toHaveLength(0);
  expect(inPanel('review-try-it:keep-test')).toHaveLength(0);
  expect(screen.findHostByTestId('review-try-it:more')).toBeNull();
  // Without a test to save there is nothing left for the menu.
  await screen.pressByTestIdAsync('review-try-it:expectation:rename');
  await screen.update(<PagePinnedBarSlotContext.Provider value={slot}>
    <ReviewTryItReport {...report} onKeepTest={undefined} />
    <PagePinnedBarHost slot={slot} testID="bar" />
  </PagePinnedBarSlotContext.Provider>);
  expect(screen.findHostByTestId('bar')).not.toBeNull();
  expect(screen.findHostByTestId('review-try-it:more')).toBeNull();
});

it('moves through steps and time with the keys, opens the finding and closes', async () => {
  const settings = storage.getState().settings;
  storage.setState({ settings: { ...settings, keyboardSingleKeyShortcutsEnabled: true } });
  const onOpenFinding = vi.fn();
  const onClose = vi.fn();
  const step = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'rename', stepId: 'rename-4', targetId: 'desktop', occurrence: 1, attempt: 1 };
  const press = (key: string, code = key) => act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }));
  });
  try {
    const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}><ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())], { onOpenFinding, onClose,
      findings: [{ rowId: 'finding', title: 'Renaming shows everything', decision: 'undecided', decidable: true, steps: [step] }] })} /></KeyboardShortcutProvider>);
    await layout(screen);
    await vi.waitFor(() => expect(video.time).toBe(124));
    await press('ArrowRight');
    expect(video.time).toBe(129);
    await press('ArrowLeft');
    expect(video.time).toBe(124);
    await press(' ', 'Space');
    expect(video.playing).toBe(true);
    await press('k', 'KeyK');
    expect(isSelected(screen, 'rename-3')).toBe(true);
    await press('j', 'KeyJ');
    expect(isSelected(screen, 'rename-4')).toBe(true);
    await press('Enter');
    expect(onOpenFinding).toHaveBeenCalledWith('finding');
    await press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally { storage.setState({ settings }); }
});

it('hands over the expectation, tester and attempt on screen to be kept as a test', async () => {
  const onKeepTest = vi.fn();
  const testers = [tester('qa', 'QA', buildReviewTryItReportFixture())];
  const screen = await renderScreen(<ReviewTryItReport {...props(testers, { onKeepTest })} />);
  await layout(screen);
  await screen.pressByTestIdAsync('review-try-it:expectation:save');
  // Lab `qsave/from`: under the picture, with the step it is about.
  expect(screen.findByTestId('review-try-it:step-panel')!.findAll(node => node.props.testID === 'review-try-it:keep-test')).not.toHaveLength(0);
  await screen.pressByTestIdAsync('review-try-it:keep-test');
  expect(onKeepTest).toHaveBeenCalledWith(projectTryItExpectations(testers).find(item => item.scenarioId === 'save')!.key, 'qa', 1);
  await screen.unmount();
});

it('offers to keep everything once nothing is left to decide, and not before', async () => {
  const onKeepAll = vi.fn();
  const worked = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ story: 'passed' }))], { onKeepAll })} />);
  await worked.pressByTestIdAsync('review-try-it:keep-all');
  expect(onKeepAll).toHaveBeenCalledOnce();
  await worked.unmount();
  const broke = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())], { onKeepAll })} />);
  expect(broke.findHostByTestId('review-try-it:keep-all')).toBeNull();
  await broke.unmount();
});

it('offers to keep how the app was tried once everything worked, and says why somebody can not', async () => {
  const open = vi.fn();
  const howToTry = { app: 'Ledger', folder: '.agents/skills/try-ledger', reason: null, open };
  const passed = [tester('qa', 'QA', buildReviewTryItReportFixture({ story: 'passed' }))];
  const worked = await renderScreen(<ReviewTryItReport {...props(passed, { howToTry })} />);
  expect(worked.getTextContent()).toContain('.agents/skills/try-ledger');
  await worked.pressByTestIdAsync('review-try-it:how-to-try:open');
  expect(open).toHaveBeenCalledOnce();
  await worked.unmount();
  const refused = await renderScreen(<ReviewTryItReport {...props(passed, { howToTry: { ...howToTry, reason: 'MacBook Pro is offline', open: null } })} />);
  expect(refused.getTextContent()).toContain('MacBook Pro is offline');
  expect(refused.findHostByTestId('review-try-it:how-to-try:open')).toBeNull();
  await refused.unmount();
  const broke = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())], { howToTry })} />);
  expect(broke.findHostByTestId('review-try-it:how-to-try')).toBeNull();
  await broke.unmount();
});

const again = (overrides: Partial<NonNullable<Props['again']>> = {}): NonNullable<Props['again']> =>
  ({ round: 2, code: { commit: 'a5c09e2'.padEnd(40, '0') }, starting: false, start: vi.fn(async () => ({ ok: true as const })), ...overrides });

it('tries again only what failed, or everything, and says how much that is', async () => {
  const offer = again();
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ phone: true }))], { again: offer })} />);
  expect(screen.findHostByTestId('review-try-it:again-panel')).toBeNull();
  await screen.pressByTestIdAsync('review-try-it:again');
  const failed = screen.findHostByTestId('review-try-it:again:failed_only')!;
  expect(failed.props['aria-checked'] ?? failed.props.accessibilityState?.checked).toBe(true);
  expect(screen.getTextContent()).toContain('Renaming keeps the filter’s results');
  expect(screen.getTextContent()).toContain('All 4 expectations');
  expect(screen.getTextContent()).toContain('Runs as round 2 on a5c09e2');
  expect(screen.getTextContent()).toContain('Try 1 again');
  await screen.pressByTestIdAsync('review-try-it:again:everything');
  expect(screen.getTextContent()).toContain('Try 4 again');
  await screen.pressByTestIdAsync('review-try-it:again-start');
  expect(offer.start).toHaveBeenCalledExactlyOnceWith('everything');
  expect(screen.findHostByTestId('review-try-it:again-panel')).toBeNull();
});

it('keeps the choice open with the reason when another round is refused', async () => {
  const start = vi.fn(async () => ({ ok: false as const, message: 'You can’t start this.' }));
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())], { again: again({ start, code: null }) })} />);
  await screen.pressByTestIdAsync('review-try-it:again');
  expect(screen.getTextContent()).toContain('Runs as round 2');
  expect(screen.getTextContent()).not.toContain('Runs as round 2 on');
  await screen.pressByTestIdAsync('review-try-it:again-start');
  expect(start).toHaveBeenCalledExactlyOnceWith('failed_only');
  expect(screen.findHostByTestId('review-try-it:again-failure')).not.toBeNull();
  expect(screen.getTextContent()).toContain('You can’t start this.');
});

it('offers only everything when nothing failed, and nothing to a reader', async () => {
  const testers = [tester('qa', 'QA', buildReviewTryItReportFixture({ story: 'passed' }))];
  const screen = await renderScreen(<ReviewTryItReport {...props(testers, { again: again() })} />);
  await screen.pressByTestIdAsync('review-try-it:again');
  expect(screen.findHostByTestId('review-try-it:again:failed_only')).toBeNull();
  expect(screen.findHostByTestId('review-try-it:again:everything')).not.toBeNull();
  await screen.update(<ReviewTryItReport {...props(testers, { again: null })} />);
  expect(screen.findHostByTestId('review-try-it:again')).toBeNull();
  expect(screen.findHostByTestId('review-try-it:again-panel')).toBeNull();
});

it.each([true, false])('offers Failed only for an unreached feature with existing steps: %s', async withSteps => {
  const report = buildReviewTryItReportFixture({ story: 'passed' });
  const offer = again();
  const subject = { ...report, steps: withSteps ? report.steps : [],
    scenarios: [...report.scenarios, { scenarioId: 'receipt', title: 'Print the receipt', reason: 'Shows the price' }] };
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', subject)], { again: offer })} />);
  await screen.pressByTestIdAsync('review-try-it:again');
  expect(screen.findHostByTestId('review-try-it:again:failed_only')).not.toBeNull();
  expect(screen.getTextContent()).toContain('Print the receipt');
  await screen.pressByTestIdAsync('review-try-it:again-start');
  expect(offer.start).toHaveBeenCalledExactlyOnceWith('failed_only');
});

const ROUND_1 = { ordinal: 1, finishedAt: new Date(2026, 0, 5, 14, 20).getTime(), commit: '9c1e4b2',
  outcomes: [{ reviewerId: 'qa', tryIt: buildReviewTryItReportFixture() }] };

const chosen = (story: 'features' | 'features_missed' | 'features_none', overrides: Partial<Props> = {}) => {
  const testers = [tester('claude', 'Claude', buildReviewTryItReportFixture({ story }))];
  return props(testers, { features: projectTryItRound(testers).features, ...overrides });
};
const featureOf = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) => screen.findHostByTestId(`review-try-it:feature:${id}`);

it('goes to a pressed feature’s first step in the recording', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...chosen('features')} />);
  await layout(screen);
  expect(isSelected(screen, 'export-2')).toBe(true);
  await screen.pressByTestIdAsync('review-try-it:feature:filter');
  expect(isSelected(screen, 'filter-1')).toBe(true);
  expect(video.time).toBeLessThanOrEqual(12);
  expect(screen.findHostByTestId('review-try-it:feature:export:came')).not.toBeNull();
});

it('keeps a feature it never reached in the row and in the list, with nothing to press', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...chosen('features_missed')} />);
  expect(featureOf(screen, 'filter')?.props.role ?? featureOf(screen, 'filter')?.props.accessibilityRole).toBe('button');
  for (const id of ['review-try-it:feature:find', 'review-try-it:untried:find']) {
    const host = screen.findHostByTestId(id);
    expect(host).not.toBeNull();
    expect(host!.props.role ?? host!.props.accessibilityRole).toBeUndefined();
    expect(host!.props.tabIndex).toBeUndefined();
  }
  expect(screen.findHostByTestId('review-try-it:feature:find:came')).not.toBeNull();
});

it('names every feature when it reached none, says why once, and has nothing to play or to keep', async () => {
  const report = chosen('features_none', { onKeepTest: vi.fn(), onKeepAll: vi.fn() });
  const screen = await renderScreen(<ReviewTryItReport {...report} />);
  for (const id of ['filter', 'find', 'export']) expect(featureOf(screen, id)).not.toBeNull();
  expect(screen.getTextContent().split(report.testers[0]!.report.notCovered[0]!)).toHaveLength(2);
  for (const id of ['stage', 'step-panel', 'outline', 'keep-test', 'keep']) expect(screen.findHostByTestId(`review-try-it:${id}`)).toBeNull();
});

it('has no features where none were chosen', async () => {
  const testers = [tester('qa', 'QA', buildReviewTryItReportFixture())];
  const screen = await renderScreen(<ReviewTryItReport {...props(testers, { features: projectTryItRound(testers).features })} />);
  expect(screen.findHostByTestId('review-try-it:outline')).not.toBeNull();
  expect(screen.findHostByTestId('review-try-it:features')).toBeNull();
});

it('puts what this round tried first, and plays a kept result from its own round’s recording', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItRetriedFixture())],
    { rounds: { current: 2, earlier: [ROUND_1] }, code: { label: 'This session’s changes', commit: 'a5c09e2' } })} />);
  await layout(screen);
  const text = screen.getTextContent();
  expect(text.startsWith('Fixed. Renaming keeps the filter’s results.')).toBe(true);
  expect(text.indexOf('1 passed this round')).toBeGreaterThan(-1);
  expect(text.indexOf('3 passed in round 1')).toBeGreaterThan(text.indexOf('1 passed this round'));
  const kept = screen.findAll(node => node.props?.testID === 'review-try-it:carried');
  expect(kept).not.toHaveLength(0);
  expect(text).toMatch(/from [^·]*2:20 PM · 9c1e4b2/);
  expect(screen.findHostByTestId('review-try-it:history')).not.toBeNull();
  // It opens at what was tried now.
  await vi.waitFor(() => expect(video.files.some(path => path.includes('recording-2'))).toBe(true));
  expect(text).toContain('commit a5c09e2');
  await screen.pressByTestIdAsync('review-try-it:expectation:delete');
  const chapter = buildReviewTryItReportFixture().recordings[0]!.chapters.find(item => item.chapterId === 'desktop:delete:1')!;
  await vi.waitFor(() => expect(video.files.some(path => path.includes('recording-1'))).toBe(true));
  await vi.waitFor(() => expect(video.time).toBe(chapter.endOffsetMs / 1000));
  expect(screen.getTextContent()).toContain('commit 9c1e4b2');
});

it('leads with what was fixed, and with what still fails before that', async () => {
  const first = buildReviewTryItReportFixture();
  const earlier = [{ ...ROUND_1, outcomes: [{ reviewerId: 'qa', tryIt: { ...first,
    steps: first.steps.map(step => step.scenarioId === 'save' ? { ...step, verdict: 'failed' as const } : step) } }] }];
  const rounds = { current: 2, earlier };
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItRetriedFixture())], { rounds })} />);
  expect(screen.getTextContent()).toMatch(/^2 problems fixed\./);
  // Saving works now, but renaming still fails.
  await screen.update(<ReviewTryItReport {...props([tester('qa', 'QA', first)], { rounds })} />);
  expect(screen.getTextContent()).not.toMatch(/fixed/i);
});

it('names what the run kept of the app, the sign-in, the computer and the page, and leaves out what it didn’t', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture({ named: true }))])} />);
  await layout(screen);
  const text = screen.getTextContent();
  for (const word of ['ledger-web', 'localhost:5173/transactions', 'Signed in as', 'ledger-dev', 'saved sign-in', 'MacBook Pro']) expect(text).toContain(word);
  expect(text).not.toContain('http://');
  await screen.update(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())])} />);
  expect(screen.getTextContent()).not.toContain('Signed in as');
});

it.each([[undefined, null], ['https://example.test', 'example.test'], ['https://example.test/invoices', 'example.test/invoices']])('shows a step’s own page and no other step’s: %s', async (pageUrl, shown) => {
  const report = buildReviewTryItReportFixture({ named: true });
  const { pageUrl: _page, ...step } = report.steps.find(item => item.stepId === 'rename-4')!;
  const steps = report.steps.map(item => item.stepId === 'rename-4' ? { ...step, ...(pageUrl ? { pageUrl } : {}) } : item);
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', { ...report, steps })])} />);
  await layout(screen);
  const text = screen.getTextContent();
  expect(text).not.toContain('/transactions');
  if (shown) expect(text).toContain(`${shown} Browser`);
  else expect(text.split('localhost:5173')).toHaveLength(2);
});

it('keeps Try again on a phone: behind the decision’s menu, and as the bar itself where nothing is decided', async () => {
  const phone = await import('@/utils/platform/responsive');
  const device = vi.spyOn(phone, 'useDeviceType').mockReturnValue('phone');
  try {
    const slot = createPagePinnedBarSlot();
    const step = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'rename', stepId: 'rename-4', targetId: 'desktop', occurrence: 1, attempt: 1 };
    const screen = await renderScreen(<PagePinnedBarSlotContext.Provider value={slot}>
      <ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())], { again: again(),
        findings: [{ rowId: 'finding', title: 'Renaming shows everything', decision: 'undecided', decidable: true, steps: [step] }] })} />
      <PagePinnedBarHost slot={slot} testID="bar" />
    </PagePinnedBarSlotContext.Provider>);
    expect(screen.findHostByTestId('review-try-it:again')).toBeNull();
    await screen.pressByTestIdAsync('review-try-it:more');
    await screen.pressByTestIdAsync('review-try-it:again');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:again-panel')).not.toBeNull());
    await screen.pressByTestIdAsync('review-try-it:again-cancel');
    expect(screen.findHostByTestId('review-try-it:again-panel')).toBeNull();
    await screen.pressByTestIdAsync('review-try-it:expectation:save');
    await screen.pressByTestIdAsync('review-try-it:again');
    expect(screen.findHostByTestId('review-try-it:again-panel')).not.toBeNull();
  } finally { device.mockRestore(); }
});

it('shows the step on screen before and after the change, and keeps "after" where a step couldn’t be repeated', async () => {
  const compare = compareWith(() => beforeAfter({ 'rename-3': 'selector_not_found' }));
  const { screen, dispose } = await renderWithBigView(props([tester('qa', 'QA', compared())], { compare, code: { label: 'This session’s changes', commit: '9c1e4b2' } }));
  try {
    await screen.pressByTestIdAsync('review-try-it:compare');
    await layoutCompared(screen);
    // "Press Enter" is the eighth step tried: 7.5 s into the film, 2:04 into the recording.
    await vi.waitFor(() => { expect(pictureOf(screen, 'before')).toMatch(/@7\.5$/); expect(pictureOf(screen, 'after')).toMatch(/@124$/); });
    expect(compare.readFilm).toHaveBeenCalledExactlyOnceWith('run-1', expect.objectContaining({ blobId: 'film-blob' }), expect.anything());
    expect(screen.getTextContent()).toContain('localhost:5174');
    expect(screen.getTextContent()).toContain('9c1e4b2');
    expect(screen.getTextContent()).toContain('All 1,284 transactions. Both filter chips are gone.');
    await screen.pressByTestIdAsync('review-try-it:step:rename-3');
    await vi.waitFor(() => expect(pictureOf(screen, 'after')).toMatch(/@70$/));
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.compare.notFound'));
    expect(screen.getTextContent().split(t('reviewWalkthrough.detail.tryIt.compare.notFound'))).toHaveLength(2);
    // One film holds every step.
    expect(compare.readFilm).toHaveBeenCalledOnce();
    // Whoever only reads the Review looks at it and starts nothing.
    expect(screen.findHostByTestId('review-try-it:compare-another')).toBeNull();
  } finally { dispose(); }
});

it.each([
  [{ met: false, observed: 'No saved filters' }, 'No saved filters'],
  [{ met: true, observed: '' }, t('reviewWalkthrough.detail.tryIt.asExpected')],
  [{ met: false, observed: '' }, null],
] as const)('says under "before" what the same check found there: %j', async (beforeCheck, words) => {
  const read = beforeAfter();
  const steps = read.steps.map(item => item.address.stepId === 'rename-4' ? { ...item, beforeCheck } : item);
  const { screen, dispose } = await renderWithBigView(props([tester('qa', 'QA', compared())], { compare: compareWith(() => ({ ...read, steps })) }));
  try {
    await screen.pressByTestIdAsync('review-try-it:compare');
    await layoutCompared(screen);
    await vi.waitFor(() => expect(pictureOf(screen, 'before')).toMatch(/@7\.5$/));
    const said = screen.findHostByTestId('review-try-it:compare-before');
    if (words === null) expect(said).toBeNull();
    else expect(said?.props.children).toBe(words);
  } finally { dispose(); }
});

it('offers a reader no comparison while there is none', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())], { compare: compareWith(() => beforeAfter()) })} />);
  expect(screen.findHostByTestId('review-try-it')).not.toBeNull();
  expect(screen.findHostByTestId('review-try-it:compare')).toBeNull();
});

it('asks where the app before the change runs, keeps the question open on a refusal, and never says the private part back', async () => {
  const start = vi.fn<NonNullable<Compare['start']>>(async () => ({ ok: false, message: 'You can only view this Review.' }));
  const { screen, dispose } = await renderWithBigView(props([tester('qa', 'QA', buildReviewTryItReportFixture())], { compare: compareWith(() => beforeAfter({ all: 'not_run' }, 'running'), start) }));
  const type = (value: string) => act(async () => { screen.findAll(node => node.props.testID === 'review-try-it:compare-address' && typeof node.props.onChangeText === 'function').at(-1)!.props.onChangeText(value); });
  try {
    await screen.pressByTestIdAsync('review-try-it:compare');
    await type('not an address');
    await screen.pressByTestIdAsync('review-try-it:compare-start');
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.tryIt.addressInvalid'));
    expect(start).not.toHaveBeenCalled();
    await type('localhost:5174/transactions?key=secret');
    await screen.pressByTestIdAsync('review-try-it:compare-start');
    expect(start).toHaveBeenLastCalledWith('qa', 'http://localhost:5174/transactions?key=secret');
    expect(screen.getTextContent()).toContain('You can only view this Review.');
    start.mockResolvedValueOnce({ ok: true, link: { runId: 'run-1', baseUrl: 'http://localhost:5174/transactions' } });
    await screen.pressByTestIdAsync('review-try-it:compare-start');
    // It opens at once and says what goes on.
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.compare.repeating')));
    expect(screen.findHostByTestId('review-try-it:compare-panel')).toBeNull();
    expect(screen.findAll(node => Object.values(node.props ?? {}).some(value => typeof value === 'string' && value.includes('secret')))).toHaveLength(0);
    expect(screen.findHostByTestId('review-try-it:compare-another')).toBeNull();
  } finally { dispose(); }
});

it('follows its Run while it goes on, and offers another address once it ended', async () => {
  const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
  let answer = beforeAfter({ all: 'not_run' }, 'running');
  const compare = compareWith(() => answer, vi.fn());
  const { screen, dispose } = await renderWithBigView(props([tester('qa', 'QA', compared())], { compare }));
  const change = (runId: string) => act(async () => { publishHomeAccountChange('home', [`workflow-run:${runId}`], { changeKinds: ['automation'] }); });
  try {
    await screen.pressByTestIdAsync('review-try-it:compare');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.compare.repeating')));
    await change('another-run');
    expect(compare.read).toHaveBeenCalledOnce();
    answer = beforeAfter({ all: 'saving' });
    await change('run-1');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.compare.saving')));
    answer = beforeAfter({ all: 'not_run' }, 'failed');
    await change('run-1');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.compare.notReached')));
    expect(screen.findHostByTestId('review-try-it:compare-another')).not.toBeNull();
    // Nothing more comes of it, so nothing is read again.
    await change('run-1');
    expect(compare.read).toHaveBeenCalledTimes(3);
  } finally { dispose(); }
});

it('opens on Swipe on a phone, from behind the decision’s menu, with the way back to the report', async () => {
  const phone = await import('@/utils/platform/responsive');
  const device = vi.spyOn(phone, 'useDeviceType').mockReturnValue('phone');
  const slot = createPagePinnedBarSlot();
  const step = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'qa', scenarioId: 'rename', stepId: 'rename-4', targetId: 'desktop', occurrence: 1, attempt: 1 };
  const { screen, dispose } = await renderWithBigView(props([tester('qa', 'QA', compared())], { compare: compareWith(() => beforeAfter()),
    findings: [{ rowId: 'finding', title: 'Renaming shows everything', decision: 'undecided', decidable: true, steps: [step] }] }),
    page => <PagePinnedBarSlotContext.Provider value={slot}>{page}<PagePinnedBarHost slot={slot} testID="bar" /></PagePinnedBarSlotContext.Provider>);
  try {
    expect(screen.findHostByTestId('review-try-it:compare')).toBeNull();
    await screen.pressByTestIdAsync('review-try-it:more');
    await screen.pressByTestIdAsync('review-try-it:compare');
    // Both pictures are there before there is something to swipe.
    await vi.waitFor(async () => { await layoutCompared(screen); expect(screen.findAll(node => node.props?.accessibilityLabel === t('hunkReview.imageSwipe') && node.props.accessibilityRole === 'adjustable').length).toBeGreaterThan(0); });
    await screen.pressByTestIdAsync('review-try-it:compare-back');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:before-after')).toBeNull());
  } finally { device.mockRestore(); dispose(); }
});

it('compares where there is no recording to play, and closes back to the report', async () => {
  const { screen, dispose } = await renderWithBigView(props([tester('qa', 'QA', compared(buildReviewTryItReportFixture({ recording: 'unavailable' })))], { compare: compareWith(() => beforeAfter()) }));
  try {
    await screen.pressByTestIdAsync('review-try-it:compare');
    await layoutCompared(screen);
    await vi.waitFor(() => expect(pictureOf(screen, 'before')).toMatch(/@7\.5$/));
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.compare.noPicture'));
    await screen.pressByTestIdAsync('review-try-it:big:compare');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:before-after')).toBeNull());
  } finally { dispose(); }
});

it.each([['of a typed address', null], ['of a known commit', '4f2a91c07be1d2f3']] as const)('names the app before the change %s, and says nothing under it that nobody saw', async (_what, revision) => {
  const read = beforeAfter();
  const compare = compareWith(() => 'run' in read.base ? { ...read, base: { ...read.base, revision } } : read, vi.fn());
  const { screen, dispose } = await renderWithBigView(props([tester('qa', 'QA', compared())], { compare }));
  try {
    await screen.pressByTestIdAsync('review-try-it:compare');
    await layoutCompared(screen);
    await vi.waitFor(() => expect(screen.findHostByTestId('review-try-it:compare-another')).not.toBeNull());
    const card = screen.findByTestId('review-try-it:before-after')!.findAll(node => typeof node.type === 'string').flatMap(node => node.children).filter((child): child is string => typeof child === 'string');
    const before = card.slice(card.indexOf(t('hunkReview.imageBefore')), card.indexOf(t('hunkReview.imageAfter')));
    // Its title line, then its window; nothing after that.
    // An address alone never proves which version ran there.
    expect(before.slice(0, 3)).toEqual([t('hunkReview.imageBefore'), revision ? '4f2a91c' : t('reviewWalkthrough.detail.tryIt.compare.unknownVersion'), t('reviewWalkthrough.detail.tryIt.compare.another')]);
    expect(before).toContain('localhost:5174');
    expect(before.join(' ')).not.toContain('All 1,284 transactions');
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.tryIt.compare.comparedWith'));
  } finally { dispose(); }
});

it('gives the keyboard back to the line when Escape leaves its field', async () => {
  const focused: unknown[] = [];
  const add = vi.fn(async () => null);
  const screen = await renderScreen(<ReviewTryItAdded added={{ expectations: [], canAdd: true, add, draft: { current: { key: 'round', text: '' } } }} />,
    { createNodeMock: ({ props: node }) => ({ focus: () => focused.push(node.testID ?? node['data-testid']), blur: () => {} }) });
  try {
    expect(focused).toEqual([]);
    await screen.pressByTestIdAsync('review-try-it:add');
    focused.length = 0;
    await act(async () => { screen.findByTestId('review-try-it:add-input')!.props.onKeyPress({ nativeEvent: { key: 'Escape' } }); });
    expect(screen.findHostByTestId('review-try-it:add-input')).toBeNull();
    expect(focused).toEqual(['review-try-it:add']);
    expect(add).not.toHaveBeenCalled();
  } finally { await screen.unmount(); }
});

it('names the page of the map that can’t be read, and doesn’t say that the others are shown: the report lists what was tried', async () => {
  const screen = await renderScreen(<ReviewTryItReport {...chosen('features', { featureRead: {
    issue: { unreadable: 1, unreadableFiles: ['broken.md'], othersShown: true }, retry: () => {}, retrying: false } })} />);
  expect(screen.getTextContent()).toContain(t('appMap.unreadOne', { file: 'broken.md' }));
  expect(screen.getTextContent()).not.toContain(t('appMap.unreadOthers'));
});
