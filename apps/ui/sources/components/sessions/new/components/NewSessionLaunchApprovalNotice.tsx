import * as React from 'react';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { t } from '@/text';

/** A launch that waits on an approval: what waits, in the approval's own words, and one way to review it. */
export type NewSessionLaunchApprovalNoticeState = Readonly<{
    summary: string | null;
    onOpen: () => void;
}>;

/** Explains what waits on the draft that still holds the launch. */
export function NewSessionLaunchApprovalNotice(props: Readonly<{
    approval: NewSessionLaunchApprovalNoticeState | null | undefined;
    presentation?: 'banner' | 'line';
}>): React.ReactElement | null {
    if (!props.approval) return null;
    return (
        <ActionApprovalPendingNotice
            testID="new-session-launch-approval"
            presentation={props.presentation ?? 'banner'}
            message={props.presentation === 'line' ? t('approvals.waitingForYou') : props.approval.summary ?? t('newSession.launchApprovalTitle')}
            summary={props.presentation === 'line' ? props.approval.summary : undefined}
            description={t('newSession.launchApprovalBody')}
            onOpenApproval={props.approval.onOpen}
        />
    );
}
