// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BulkTransferFileDestination } from '@/sync/domains/transfers/runtime/transferRuntime';
import type { ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildReviewTryItReportFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { Modal } from '@/modal';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

const video = vi.hoisted(() => ({ time: 0, playing: false, uris: [] as string[], files: [] as string[], mounts: 0,
  /** Addresses this device can't decode. */
  undecodable: new Set<string>() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The decoder is the platform's.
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
        play: () => { video.playing = true; }, pause: () => { video.playing = false; },
        addListener: () => ({ remove: () => {} }),
      };
    }, [uri]),
  };
});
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

const { ReviewTryItReport } = await import('./ReviewTryItReport');
const { projectTryItExpectations } = await import('./tryItReport');
type Props = React.ComponentProps<typeof ReviewTryItReport>;

const lifetime = { scope: { serverId: 'home', accountId: 'alice' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) } as unknown as ServerAccountScopeLifetime;
const tester = (rowId: string, name: string, report: ReviewTryItReportV1): Props['testers'][number] => ({ rowId, name, agentId: null, finishedAt: 1, report });
const props = (testers: Props['testers'], overrides: Partial<Props> = {}): Props => ({
  testers, findings: [], focus: null, isActive: true, lifetime, code: null,
  onDecide: vi.fn(), onOpenFinding: vi.fn(), onClose: vi.fn(), ...overrides,
});
/** The browser's own layout: the stage gets its width. */
const layout = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
  await act(async () => { screen.findHostByTestId('review-try-it:stage')?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 590, height: 369 } } }); });
};
const isSelected = (screen: Awaited<ReturnType<typeof renderScreen>>, step: string) => {
  const host = screen.findHostByTestId(`review-try-it:step:${step}`);
  return host?.props['aria-current'] === true || host?.props['aria-current'] === 'true';
};

beforeEach(() => {
  video.time = 0; video.playing = false; video.uris = []; video.files = []; video.mounts = 0; video.undecodable.clear();
  let nextUrl = 0;
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return `blob:test-${++nextUrl}`; }
    static revokeObjectURL() {}
  });
});
afterEach(async () => { await standardCleanup(); setReducedMotionPreferenceOverride(null); vi.unstubAllGlobals(); });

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

it('opens the recording full screen at the moment on screen', async () => {
  const show = vi.spyOn(Modal, 'show').mockReturnValue('stage');
  try {
    const screen = await renderScreen(<ReviewTryItReport {...props([tester('qa', 'QA', buildReviewTryItReportFixture())])} />);
    await layout(screen);
    await vi.waitFor(() => expect(video.time).toBe(124));
    await screen.pressByTestIdAsync('review-try-it:play');
    await screen.pressByTestIdAsync('review-try-it:full-screen');
    expect(video.playing).toBe(false);
    expect(show.mock.calls[0]?.[0]).toMatchObject({ props: { items: [{ kind: 'video', startSeconds: 124,
      fileName: expect.stringMatching(/\.mp4$/), source: { source: { kind: 'resource' }, cacheKey: 'recording-1:desktop' } }] } });
  } finally { show.mockRestore(); }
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
  expect(isSelected(told, 'rename-4')).toBe(true);
  expect(told.findHostByTestId('review-try-it:only-told')).not.toBeNull();
  await told.pressByTestIdAsync('review-try-it:expectation:share');
  expect(isSelected(told, 'share-2')).toBe(true);
  expect(told.findHostByTestId('review-try-it:only-told')).toBeNull();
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
