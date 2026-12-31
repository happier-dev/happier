import { expect, it } from 'vitest';
import { t } from '@/text';
import { presentReviewFindingsError } from './reviewFindingsError';

const retry = () => {};
const failure = (errorCode: string, error: string) => ({ ok: false as const, errorCode, error });

it('keeps an exception out of the sentence and in Technical details', () => {
    const lost = failure('action_failed', 'Error');
    expect(presentReviewFindingsError({ error: 'Error', failure: lost, unsavedChoice: { retry } })).toMatchObject({
        title: t('runPage.review.couldNotSaveChoice'), reason: undefined, diagnosticCode: 'action_failed',
        diagnosticDetail: expect.stringContaining('Error'), action: { onPress: retry } });
});

it('keeps the words of a typed cause beside it', () => {
    const refused = failure('access_ended', 'Your access to this Review ended.');
    expect(presentReviewFindingsError({ error: refused.error, failure: refused, unsavedChoice: { retry: null } })).toMatchObject({
        title: t('runPage.review.couldNotSaveChoice'), reason: refused.error });
});

it('leaves every other action its own words', () => {
    expect(presentReviewFindingsError({ error: 'The question was not kept.', failure: failure('action_failed', 'The question was not kept.'), unsavedChoice: null }))
        .toMatchObject({ title: t('common.error'), reason: 'The question was not kept.' });
});
