import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { t } from '@/text';

export function SessionSetupApprovalNotice(props: Readonly<{
    testID: string;
    approval: ReturnType<typeof useMountedActionExecution>['approval'];
}>) {
    const { approval } = props;
    return approval.approvalPending && approval.approvalId ? (
        <ActionApprovalPendingNotice
            testID={props.testID}
            presentation="line"
            message={t('approvals.waitingForYou')}
            summary={approval.approvalSummary}
            onOpenApproval={approval.openApproval}
        />
    ) : null;
}
