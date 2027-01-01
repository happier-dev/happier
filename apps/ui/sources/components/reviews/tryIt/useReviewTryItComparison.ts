import * as React from 'react';
import type { BinaryBlobReferenceV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import type { ReviewBeforeAfterReadV1 } from '@happier-dev/protocol/reviews/reviewBeforeAfterV1';
import { reviewTryItStepAddressKeyV1, type ReviewTryItComparisonLinkV1, type ReviewTryItStepResultV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { WORKFLOW_NOT_SET_UP } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';

import type { ImageCompareSide } from '@/components/workspaces/scm/review/imageCompare/imageCompareModel';
import type { FilePreviewSource, UseFilePreviewSourceInput } from '@/components/ui/media/useFilePreviewSource';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { describeMissingWorkflowTestFilm } from '@/components/workflows/run/workflowTestFilm';
import { withVideoFrameSource } from '@/components/workspaces/files/file/videoFrameAccess';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { t } from '@/text';

import { useRecordingMedia } from './ReviewTryItPlayer';
import { tryItAddress, type TryItMoment, type TryItTester } from './tryItReport';

type Failure = Readonly<{ ok: false; message: string }>;

/** The same steps on the app as it was before the change: how a report reads that, and starts it. */
export type TryItCompare = Readonly<{
  read: (reviewerId: string, signal: AbortSignal) => Promise<Readonly<{ ok: true; value: ReviewBeforeAfterReadV1 }> | Failure>;
  /** Null for whoever can't start one, and where the code stands on no known computer. */
  start: ((reviewerId: string, baseUrl: string) => Promise<Readonly<{ ok: true; link: ReviewTryItComparisonLinkV1 }> | Failure>) | null;
  readFilm: (runId: string, reference: BinaryBlobReferenceV1, signal: AbortSignal) => Promise<Uint8Array>;
}>;

type Base = Extract<ReviewBeforeAfterReadV1['base'], { url: string }>;
type Before = ReviewBeforeAfterReadV1['steps'][number]['before'];
type Reading = Readonly<{ runId: string; read: ReviewBeforeAfterReadV1 | null; failure: string | null }>;

const runEnded = (base: Base) => isTerminalWorkflowRunState(base.run.state) || base.run.state === 'interrupted';

/** Nothing more will come of it on its own. */
function isSettled({ base, steps }: ReviewBeforeAfterReadV1): boolean {
  return !('run' in base) || runEnded(base) && !steps.some(step => step.before.kind === 'unavailable' && step.before.reason === 'saving');
}

/** One tester's comparison: the recorded one, or the one just started here. It is read while it is on screen, and again whenever its Run changes. */
export function useTryItComparison(input: Readonly<{
  compare: TryItCompare | null; tester: TryItTester; lifetime: ServerAccountScopeLifetime | null; active: boolean;
}>) {
  const { active, compare, lifetime, tester } = input;
  const reviewerId = tester.rowId;
  const recorded = tester.report.comparison ?? null;
  const [started, setStarted] = React.useState<Readonly<{ reviewerId: string; instead: string | null; link: ReviewTryItComparisonLinkV1 }> | null>(null);
  // Once the report names another one than when this was started, the report knows better.
  const link = started && started.reviewerId === reviewerId && started.instead === (recorded?.runId ?? null) ? started.link : recorded;
  const runId = link?.runId ?? null;
  const [reading, setReading] = React.useState<Reading | null>(null);
  const [retries, retry] = React.useReducer((count: number) => count + 1, 0);
  const current = reading?.runId === runId ? reading : null;
  const settled = current?.read ? isSettled(current.read) : false;
  const read = compare?.read;

  React.useEffect(() => {
    if (!active || !read || !runId || !lifetime || settled) return;
    const controller = new AbortController();
    let reading = false;
    let changed = false;
    const load = async () => {
      if (reading) { changed = true; return; }
      reading = true;
      do {
        changed = false;
        const result = await read(reviewerId, controller.signal);
        if (controller.signal.aborted) return;
        // A failed read leaves what is already known in place.
        setReading(previous => result.ok ? { runId, read: result.value, failure: null }
          : { runId, read: previous?.runId === runId ? previous.read : null, failure: result.message });
      } while (changed);
      reading = false;
    };
    void load();
    const unsubscribe = subscribeVisibleWorkflowRunListInvalidation({ lifetime, runIds: [runId], isVisibleWindowLoaded: () => true, invalidate: () => { void load(); } });
    return () => { controller.abort(); unsubscribe(); };
  }, [active, lifetime, read, retries, reviewerId, runId, settled]);

  const begin = compare?.start;
  const start = React.useCallback(async (baseUrl: string) => {
    if (!begin) return { ok: false as const, message: t('common.unavailable') };
    const result = await begin(reviewerId, baseUrl);
    if (result.ok) setStarted({ reviewerId, instead: recorded?.runId ?? null, link: result.link });
    return result;
  }, [begin, recorded?.runId, reviewerId]);
  return { link, read: current?.read ?? null, failure: current?.failure ?? null, settled, retry, start: begin ? start : null };
}
export type TryItComparison = ReturnType<typeof useTryItComparison>;

/** The film's own frame at a moment. */
type Still = Readonly<{ uri: string; atMs: number; picture: string | null; size?: Readonly<{ width: number; height: number }> }>;

/** One full picture of a recording, read by a decoder of its own; the one before it leaves the screen with its moment. */
export function useStill(uri: string | null, atMs: number | null): Still | null {
  const [still, setStill] = React.useState<Still | null>(null);
  React.useEffect(() => {
    if (uri === null || atMs === null) return;
    const lifetime = new AbortController();
    const settle = (picture: string | null, size?: Still['size']) => { if (!lifetime.signal.aborted) setStill({ uri, atMs, picture, ...(size ? { size } : {}) }); };
    withVideoFrameSource(uri, async controls => {
      const frame = await controls.readFrame({ timeSeconds: atMs / 1000, signal: lifetime.signal });
      settle(frame.uri, { width: frame.width, height: frame.height });
    }, lifetime.signal)
      .catch(() => settle(null));
    return () => lifetime.abort();
  }, [atMs, uri]);
  return still !== null && still.uri === uri && still.atMs === atMs ? still : null;
}

const NO_FILM: FilePreviewSource = { kind: 'uri', uri: '' };
const LOADING: ImageCompareSide = { kind: 'noPreview', reason: 'loading' };

/** Both pictures of one step, each at the end of that step. */
export function useTryItBeforeAfter(input: Readonly<{
  comparison: TryItComparison; compare: TryItCompare | null; lifetime: ServerAccountScopeLifetime | null; active: boolean;
  step: ReviewTryItStepResultV1; moment: TryItMoment | null; media: ReturnType<typeof useRecordingMedia>;
}>) {
  const { active, compare, comparison, lifetime, media, moment, step } = input;
  const { failure, link, read, retry } = comparison;
  const runId = link?.runId ?? null;
  const key = reviewTryItStepAddressKeyV1(tryItAddress(step));
  const compared = React.useMemo(() => read?.steps.find(item => reviewTryItStepAddressKeyV1(item.address) === key), [key, read]);
  const before = compared?.before ?? null;
  // Every step of a comparison stands in one film.
  const download = before?.kind === 'workflow_film' ? before.download : null;
  const blobId = download?.blobId ?? null;
  const readFilm = compare?.readFilm;
  const source = React.useMemo((): FilePreviewSource => runId && download && lifetime && readFilm ? {
    kind: 'resource', id: JSON.stringify(['workflow-run-film', lifetime.scope.serverId, lifetime.scope.accountId, runId, download.blobId]),
    name: download.blobId, lifetime, readBytes: signal => readFilm(runId, download, signal),
    // The blob is the film: a later read of the same comparison names it again.
  } : NO_FILM, [blobId, lifetime, readFilm, runId]);
  const film = useRecordingMedia(source, { cacheKey: download?.sha256 ?? null, mimeType: download?.mime ?? null, sizeBytes: download?.sizeBytes ?? null }, active);
  const beforeStill = useStill(active ? film.uri : null, before?.kind === 'workflow_film' ? before.atMs : null);
  const afterStill = useStill(active ? media.uri : null, moment?.stillAtMs ?? null);

  const side = (still: Still | null, recording: ReturnType<typeof useRecordingMedia>): ImageCompareSide => recording.failed || still?.picture === null
    ? { kind: 'without', state: 'error', words: t('reviewWalkthrough.detail.tryIt.compare.noPicture'), ...(recording.failed ? { onRetry: recording.retry } : {}) }
    : still?.picture ? { kind: 'present', uri: still.picture, sizeBytes: null } : LOADING;
  const missing = before?.kind === 'unavailable' ? describeMissingBefore(before.reason, read!.base) : null;
  return {
    before: before?.kind === 'workflow_film' ? side(beforeStill, film)
      : missing ? { kind: 'without' as const, state: missing.going ? 'loading' as const : 'empty' as const, words: missing.words }
      : failure ? { kind: 'without' as const, state: 'error' as const, words: failure, onRetry: retry }
      : read ? { kind: 'without' as const, state: 'empty' as const, words: t('reviewWalkthrough.detail.tryIt.compare.notRepeated') } : LOADING,
    after: moment && moment.stillAtMs !== null ? side(afterStill, media) : { kind: 'without' as const, state: 'empty' as const, words: t('reviewWalkthrough.detail.tryIt.compare.noPicture') },
    beforeInput: stillInput(beforeStill),
    afterInput: stillInput(afterStill),
    /** What the step's own check found in the app before the change. */
    beforeCheck: compared?.beforeCheck,
  } satisfies Readonly<{ before: ImageCompareSide; after: ImageCompareSide; beforeInput: UseFilePreviewSourceInput; afterInput: UseFilePreviewSourceInput;
    beforeCheck: ReviewBeforeAfterReadV1['steps'][number]['beforeCheck'] }>;
}

const stillInput = (still: Still | null): UseFilePreviewSourceInput => ({ enabled: still?.picture != null, source: { kind: 'uri', uri: still?.picture ?? '' } });

/** Why a step has no picture from before the change, in one plain sentence. */
export function describeMissingBefore(reason: Extract<Before, { kind: 'unavailable' }>['reason'], base: ReviewBeforeAfterReadV1['base']): Readonly<{ words: string; going?: true }> {
  const running = 'run' in base && !runEnded(base);
  switch (reason) {
    case 'run_not_found': return { words: t('reviewWalkthrough.detail.tryIt.compare.noAccess') };
    case 'not_run': case 'capture_unavailable':
      if (running) return base.run.state === 'running' || base.run.state === 'queued' || base.run.state === 'claimed'
        ? { words: t('reviewWalkthrough.detail.tryIt.compare.repeating'), going: true } : { words: t('reviewWalkthrough.detail.tryIt.compare.waiting') };
      return { words: reason === 'capture_unavailable' ? t('reviewWalkthrough.detail.tryIt.compare.noPicture')
        : 'run' in base && base.run.state === 'succeeded' ? t('reviewWalkthrough.detail.tryIt.compare.notRepeated') : t('reviewWalkthrough.detail.tryIt.compare.notReached') };
    case 'saving': return { words: t('reviewWalkthrough.detail.tryIt.compare.saving'), going: true };
    case WORKFLOW_NOT_SET_UP: return { words: t('reviewWalkthrough.detail.tryIt.compare.notSetUp') };
    case 'selector_not_found': return { words: t('reviewWalkthrough.detail.tryIt.compare.notFound') };
    case 'needs_saved_secret': case 'protected_operand': case 'session_operand_unavailable': return { words: t('reviewWalkthrough.detail.tryIt.compare.isPrivate') };
    case 'unsupported_target': case 'missing_steps': case 'needs_agent': case 'needs_check': return { words: t('reviewWalkthrough.detail.tryIt.compare.needsTester') };
    case 'policy_denied': case 'blocked_by_policy': case 'url_scheme_blocked': case 'cdp_method_blocked': return { words: t('reviewWalkthrough.detail.tryIt.compare.notAllowed') };
    case 'passed': return { words: t('reviewWalkthrough.detail.tryIt.compare.noPicture') };
    case 'quota_exceeded': case 'retention_limit': case 'capture_failed': case 'unsupported': case 'permission_denied': case 'storage_unavailable':
    case 'media_persistence_failed': case 'session_closed': case 'logout': case 'user_stopped':
      return { words: t(describeMissingWorkflowTestFilm({ status: 'not_kept', reason }) ?? 'reviewWalkthrough.detail.tryIt.compare.noPicture') };
    default: return { words: t('reviewWalkthrough.detail.tryIt.compare.notRepeated') };
  }
}
