import type { BrowserRecordingOutcomeReasonV1 } from '@happier-dev/protocol/browser/recording/v1';

import { t } from '@/text';

/** Why a recording ended before anybody stopped it, where a person can use the reason. */
export function describeRecordingEnd(reason: BrowserRecordingOutcomeReasonV1 | undefined): string | undefined {
    switch (reason) {
        case 'policy_revoked': return t('browserRecording.status.stoppedForPrivacy');
        case 'session_closed': return t('browserRecording.status.endedWithSource');
        default: return undefined;
    }
}
