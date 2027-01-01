import type { WorkSuggestionNoticeFactsV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';

import { t } from '@/text/i18n';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

export function formatWorkSuggestionCopy({ itemTitle, sessionTitle, reason }: WorkSuggestionNoticeFactsV1) {
    const date = formatWithCachedDateTimeFormatter(reason.sinceMs, undefined, { dateStyle: 'long' });
    const titles = { itemTitle, sessionTitle: sessionTitle ?? t('session.untitled') };
    if (reason.kind === 'item_completed') {
        return {
            whyNow: t('inbox.work.suggestion.completedSince', { date }),
            prompt: t('inbox.work.suggestion.completedPrompt', titles),
        };
    }

    const statusReason = reason.statusReason;
    return {
        whyNow: statusReason === null || statusReason === 'blocked'
            ? t('inbox.work.suggestion.blockedSince', { date })
            : t('inbox.work.suggestion.blockedSinceWithReason', {
                date,
                reason: t(`inbox.work.suggestion.reasons.${statusReason}`),
            }),
        prompt: t('inbox.work.suggestion.blockedPrompt', titles),
    };
}
