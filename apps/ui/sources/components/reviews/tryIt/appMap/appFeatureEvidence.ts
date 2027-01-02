import { readReviewTryItTargetTurnV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import type { AppFeatureDiscoveryV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import {
    normalizeReviewTryItStepAddressV1,
    type ReviewTryItComparisonAddressV1,
    type ReviewTryItRecordingV1,
    type ReviewTryItReportV1,
    type ReviewTryItStepRefV1,
} from '@happier-dev/protocol/reviews/reviewTryItV1';
import type { ImageRectV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';

import type { AppFeatureUpdate } from './appFeatureDiscoveries';

export type AppFeatureCover = Readonly<{
    recording: ReviewTryItRecordingV1;
    chapterId: string;
    atMs: number;
    crop: ImageRectV1;
}>;

export type AppFeatureEvidence = Readonly<{ recording?: ReviewTryItStepRefV1; cover?: AppFeatureCover }>;

function only<T>(items: readonly T[]): T | undefined {
    return items.length === 1 ? items[0] : undefined;
}

/** Larger than any screen, so the picture is as much of it as its shape holds, from the top. */
const WHOLE_SCREEN = { x: 0, y: 0, width: 100_000, height: 62_500 } as const;

export type AppFeatureSource = Readonly<{ address: ReviewTryItComparisonAddressV1; sessionId: string; report: ReviewTryItReportV1 }>;

/** Every moment this feature's own step was recorded at, each as a picture the person can choose. */
export function readAppFeatureMoments(update: AppFeatureUpdate, source: AppFeatureSource): NonNullable<AppFeatureDiscoveryV1['picture']>[] {
    const { report } = source;
    const crop = update.discovery.picture?.crop ?? WHOLE_SCREEN;
    const seen = new Set<string>();
    return report.steps.flatMap(step => step.moments).flatMap(({ recordingId, chapterId }) => {
        const chapter = report.recordings.find(film => film.recordingId === recordingId)?.chapters.find(item => item.chapterId === chapterId);
        const key = `${recordingId}:${chapterId}`;
        if (!chapter || seen.has(key)) return [];
        seen.add(key);
        const choice = { kind: 'moment' as const, recordingId, chapterId, atMs: chapter.endOffsetMs, crop };
        return resolveAppFeatureEvidence(update, source, choice).cover ? [choice] : [];
    });
}

/** The caller uses the same admitted tester Session to read the update and select its reviewer outcome. */
export function resolveAppFeatureEvidence(
    update: AppFeatureUpdate,
    source: AppFeatureSource,
    picture: AppFeatureDiscoveryV1['picture'] = update.discovery.picture,
): AppFeatureEvidence {
    const { discovery, seq } = update;
    const { evidence } = discovery;
    if (!evidence || discovery.page.notReached !== undefined) return {};
    const { address, report, sessionId } = source;
    const turn = readReviewTryItTargetTurnV1(report, evidence.targetId);
    if (turn === null) return {};
    if (turn && (turn.sessionId !== sessionId || seq < turn.startSeqInclusive || seq > turn.endSeqInclusive)) return {};

    const step = only(report.steps.filter(item => !item.carriedFrom && item.scenarioId === discovery.page.name
        && item.targetId === evidence.targetId
        && item.actions.some(action => action.requestId === evidence.requestId && action.status === 'succeeded')));
    if (!step) return {};
    const recording = { ...address, ...normalizeReviewTryItStepAddressV1(step) };
    if (!picture) return { recording };

    // The existing report names the chapters and their Action ids. An older report can link a request to
    // a chapter when the Action occurs exactly once in this step. An explicit moment needs no inference.
    let actionId: string | undefined;
    if (picture.kind === 'request') {
        actionId = step.actions.find(action => action.requestId === picture.requestId && action.status === 'succeeded')?.actionId;
        if (!actionId || step.actions.filter(action => action.actionId === actionId).length !== 1) return { recording };
    }
    const cover = only(step.moments.flatMap(moment => {
        if (picture.kind === 'moment' && (picture.recordingId !== moment.recordingId || picture.chapterId !== moment.chapterId)) return [];
        const film = only(report.recordings.filter(item => item.recordingId === moment.recordingId && item.targetId === step.targetId
            && item.sessionId === sessionId && item.mediaRef?.mediaKind === 'video'));
        const chapter = film && only(film.chapters.filter(item => item.chapterId === moment.chapterId));
        if (!film || !chapter || (picture.kind === 'request' && (chapter.actionId !== actionId || chapter.status !== 'succeeded'))) return [];
        const atMs = picture.kind === 'moment' ? picture.atMs : chapter.endOffsetMs;
        if (atMs < chapter.startOffsetMs || atMs > chapter.endOffsetMs) return [];
        return [{ recording: film, chapterId: chapter.chapterId, atMs, crop: picture.crop }];
    }));
    return cover ? { recording, cover } : { recording };
}
