import type { BrowserReviewedFormV1 } from '@happier-dev/protocol/browser/automation/v1';

import { formatBrowserDisplayUrl } from '@/sync/domains/browser/shell/address';
import { t } from '@/text';

type ReviewedFormFact = Readonly<{ label: string; value: string }>;

/** What the page says it would send, for the card and for the spoken question: where it goes, the button that sends it and every value. */
export function describeReviewedForm(form: BrowserReviewedFormV1): readonly [destination: ReviewedFormFact, ...ReviewedFormFact[]] {
    return [
        { label: t('voicePresence.browserWork.destination'), value: formatBrowserDisplayUrl(form.destination) },
        { label: t('voicePresence.browserWork.button'), value: form.control },
        ...form.fields.map(({ label, value }) => ({ label, value: value === null ? t('voicePresence.browserWork.hidden')
            : typeof value === 'boolean' ? t(value ? 'common.yes' : 'common.no') : value || t('voicePresence.browserWork.empty') })),
    ];
}

/** The same in one line of words. */
export function summarizeReviewedForm(form: BrowserReviewedFormV1): string {
    return `${[t('voicePresence.browserWork.ready'), ...describeReviewedForm(form).map(({ label, value }) => `${label}: ${value}`)].join('. ')}.`;
}
