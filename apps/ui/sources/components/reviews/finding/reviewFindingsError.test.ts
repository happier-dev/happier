import { expect, it } from 'vitest';
import { t } from '@/text';
import { describeReviewTaskRefusal, presentReviewFindingsError, presentReviewFindingsReadFailure, presentUnsavedReviewChoice } from './reviewFindingsError';

const retry = () => {};
const failure = (errorCode: string, error: string) => ({ ok: false as const, errorCode, error });

it('keeps an exception out of the sentence and in Technical details', () => {
    const lost = failure('action_failed', 'Error');
    expect(presentUnsavedReviewChoice({ failure: lost, retry })).toMatchObject({
        title: t('runPage.review.couldNotSaveChoice'), reason: undefined, diagnosticCode: 'action_failed',
        diagnosticDetail: expect.stringContaining('Error'), action: { onPress: retry } });
});

it('keeps the words of a typed cause beside it', () => {
    const refused = failure('access_ended', 'Your access to this Review ended.');
    expect(presentUnsavedReviewChoice({ failure: refused, retry: null })).toMatchObject({
        title: t('runPage.review.couldNotSaveChoice'), reason: refused.error });
});

it('leaves every other action its own words', () => {
    expect(presentReviewFindingsError({ error: 'The question was not kept.', failure: failure('action_failed', 'The question was not kept.') }))
        .toMatchObject({ title: t('common.error'), reason: 'The question was not kept.' });
});

it.each(['task_not_found', 'resource_permission_denied'])('leads from a Task that %s keeps closed to Request changes', code => {
    const model = { error: code, failure: failure(code, code) };
    const onRequestChanges = () => {};
    expect(presentReviewFindingsError(model, onRequestChanges)).toMatchObject({ reason: t('reviewImprove.taskNotShared'), action: { onPress: onRequestChanges } });
    expect(presentReviewFindingsError(model)?.action).toBeUndefined();
});

it('names the way on from a Task whose new work is paused', () => {
    const line = presentReviewFindingsError({ error: 'on_hold', failure: failure('on_hold', 'on_hold') }, () => {});
    expect(line).toMatchObject({ reason: t('reviewImprove.taskOnHold', { action: t('plugins.triage.tasks.hold.allow') }) });
    expect(line?.action).toBeUndefined();
    expect(describeReviewTaskRefusal('task_claimed')).toBeNull();
});

it.each([failure('action_failed', 'Failed to fetch'), failure('action_failed', 'server_unreachable'), failure('server_unreachable', 'server_unreachable')])('leaves an unreachable Home ($errorCode, $error) to the page, which says it only while it is true', lost => {
    expect(presentUnsavedReviewChoice({ failure: lost, retry })).toMatchObject({ title: t('runPage.review.couldNotSaveChoice'), reason: undefined, action: { onPress: retry } });
    expect(presentReviewFindingsReadFailure(lost)).toMatchObject({ title: t('runPage.review.findingsUnavailable'), reason: undefined, diagnosticCode: lost.errorCode });
});

it('keeps a code without words of a Home that answered 503 in Technical details', () => {
    const code = 'home_temporarily_unavailable';
    const line = presentUnsavedReviewChoice({ failure: { ok: false, errorCode: code, error: code, details: { httpStatus: 503 } }, retry: () => {} });
    expect(line.reason).toBeUndefined();
    expect(line.diagnosticCode).toBe(code);
});
