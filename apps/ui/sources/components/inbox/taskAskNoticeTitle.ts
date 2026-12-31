import type { TaskAskNoticeSourceV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';

import { t } from '@/text';

export function taskAskNoticeTitle(source: TaskAskNoticeSourceV1): string {
    const name = source.actorName ?? t('common.unknown');
    switch (source.event) {
        case 'asked': return t('sessionWork.cameBack.person.noticeAsked', { name });
        case 'taken': return t('sessionWork.cameBack.person.noticeTaken', { name });
        case 'not_now': return t('sessionWork.cameBack.person.noticeGaveBack', { name });
        case 'taken_back': return t('sessionWork.cameBack.person.noticeTakenBack', { name });
    }
}
