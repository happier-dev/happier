import type { UseFilePreviewSourceInput } from '@/components/ui/media/useFilePreviewSource';
import { t } from '@/text';

import { reviewFindingActorName } from './reviewFindingFacts';
import { isRecordedFindingCheck, type ReviewDetailFindingCheck, type ReviewDetailRoundFindingChecks } from './reviewRoundFindingChecks';

type Reviewers = Parameters<typeof reviewFindingActorName>[1];

function checkerName(check: ReviewDetailFindingCheck, reviewers: Reviewers): string | null {
    return check.kind === 'unknown' ? null : check.by.kind === 'reviewer' ? check.by.displayName : reviewFindingActorName(check.by, reviewers);
}

/** The picture a reviewer kept of what came out, as this device reads it. */
export type ReviewFindingCheckPictureView = Readonly<{ title: string; width: number; height: number; source: UseFilePreviewSourceInput }>;

/** How one finding is known, in the words its row, its page and its card say; null when nobody said. */
export type ReviewFindingCheckView = Readonly<
    | { kind: 'read'; word: string; lead: string }
    | { kind: 'tried'; word: string; lead: string; evidence: Extract<ReviewDetailFindingCheck, { kind: 'tried' }>['evidence'];
        picture: ReviewFindingCheckPictureView | null }
>;

export function presentReviewFindingCheck(check: ReviewDetailFindingCheck | undefined, reviewers: Reviewers, serverId: string | null): ReviewFindingCheckView | null {
    if (!check || check.kind === 'unknown') return null;
    if (check.kind === 'read') return { kind: 'read', word: t('reviewWalkthrough.detail.checks.onlyRead'), lead: t('reviewWalkthrough.detail.checks.readCode') };
    if (isRecordedFindingCheck(check)) {
        return { kind: 'tried', word: t('reviewWalkthrough.detail.checks.reallyTried'), lead: t('reviewWalkthrough.detail.checks.usedApp'), evidence: check.evidence, picture: null };
    }
    const name = checkerName(check, reviewers) ?? t('reviewWalkthrough.detail.unnamedVerifier');
    return { kind: 'tried', word: t('reviewWalkthrough.detail.checks.saysTried', { name }), lead: t('reviewWalkthrough.detail.checks.saysRanTest', { name }), evidence: check.evidence,
        picture: checkPicture(check.evidence, serverId) };
}

function checkPicture(evidence: Extract<ReviewDetailFindingCheck, { kind: 'tried' }>['evidence'], serverId: string | null): ReviewFindingCheckPictureView | null {
    const picture = evidence.kind === 'test' ? evidence.picture : undefined;
    // Only a file kept with its Session can be read from here.
    if (evidence.kind !== 'test' || !picture?.file || picture.file.storage !== 'session') return null;
    const { sessionId, path, sha256, mimeType } = picture.file;
    return { title: evidence.summary, width: picture.width, height: picture.height,
        source: { enabled: true, source: { kind: 'session', sessionId, ...(serverId ? { serverId } : {}), filePath: path }, cacheKey: sha256, mimeType, sizeBytes: picture.sizeBytes } };
}

/** "2 really tried, 1 only read" (lab 10-4) from the owner's counts; what a reviewer only reports says whose word it is. */
export function reviewFindingChecksFact(checks: ReviewDetailRoundFindingChecks | undefined, reviewers: Reviewers): string | null {
    const counts = checks?.counts;
    if (!counts) return null;
    const names = new Set([...checks.byFindingId.values()].flatMap(check =>
        check.kind === 'tried' && !isRecordedFindingCheck(check) ? [checkerName(check, reviewers)] : []));
    const [name] = names;
    const more = counts.tried > 0;
    const parts = [
        ...(counts.tried > 0 ? [t('reviewWalkthrough.detail.checks.triedCount', { count: counts.tried })] : []),
        ...(counts.reported > 0 ? [names.size === 1 && name ? t('reviewWalkthrough.detail.checks.reportedBy', { name, count: counts.reported, more })
            : t('reviewWalkthrough.detail.checks.reportedCount', { count: counts.reported, more })] : []),
        ...(counts.read > 0 ? [t('reviewWalkthrough.detail.checks.readCount', { count: counts.read })] : []),
    ];
    return t('reviewWalkthrough.detail.checks.fact', { parts });
}
