import * as React from 'react';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { useRunIdsHeldForSetupAnswer } from '@/sync/domains/actionOperations/useActionOperations';
import { t } from '@/text';

/** The Run's open setup question with the way to answer it; nothing for anybody who cannot. */
export const ExecutionRunSetupAnswerNotice = React.memo((props: Readonly<{ runId: string; serverId: string | null | undefined }>) => {
    const held = useRunIdsHeldForSetupAnswer(props.serverId, [props.runId]);
    const { serverId } = props;
    if (!serverId || held === '') return null;
    return <ActionApprovalPendingNotice testID="execution-run-setup-answer" message={t('sessionAgentActivity.setupWait.you')}
        onOpenApproval={() => openActionOperationDetail({ serverId, operationId: props.runId })} />;
});
