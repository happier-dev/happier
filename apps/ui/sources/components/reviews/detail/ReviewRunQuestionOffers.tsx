import * as React from 'react';
import { EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { toStructuredQuestionPermissionInput } from '@happier-dev/protocol/plugins/interactions/transientV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { ExecutionRunPromptSource } from '@/components/tools/shell/permissions/ExecutionRunPromptSource';
import type { ExecutionRunPromptResponse } from '@/components/tools/shell/permissions/executionRunPromptResponseTarget';
import { UserActionPromptCard } from '@/components/tools/shell/userActions/UserActionPromptCard';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import type { ReviewRunQuestionOffer } from './useReviewQuestionRuns';

const NO_PENDING_REQUESTS: ReadonlySet<string> = new Set();

type AnswerOffer = (offer: ReviewRunQuestionOffer, response: ExecutionRunPromptResponse) => Promise<void>;

const ReviewRunQuestionCard = React.memo(function ReviewRunQuestionCard(props: Readonly<{
    row: ReviewRunQuestionOffer;
    serverId?: string;
    answer?: AnswerOffer;
}>) {
    const { row, answer } = props;
    const request = React.useMemo((): PendingPermissionRequest => ({
        id: row.offer.requestId,
        tool: 'AskUserQuestion',
        kind: 'user_action',
        arguments: toStructuredQuestionPermissionInput(row.offer),
        createdAt: null,
    }), [row.offer]);
    const target = React.useMemo(() => ({
        executionRunId: row.runId,
        pendingRequestIds: NO_PENDING_REQUESTS,
        respond: answer ? (response: ExecutionRunPromptResponse) => answer(row, response) : undefined,
    }), [row, answer]);
    return <ExecutionRunPromptSource runId={row.runId} serverId={props.serverId}>
        <UserActionPromptCard request={request} metadata={null} location={null} serverId={props.serverId}
            canApprovePermissions={answer !== undefined} executionRun={target} />
    </ExecutionRunPromptSource>;
});

export function ReviewRunQuestionOffers(props: Readonly<{
    offers: readonly ReviewRunQuestionOffer[];
    binding: ServerCredentialAccountScopeBinding | null;
    canAnswer: boolean;
}>) {
    const { executeValue, ready } = useMountedActionExecution(props.binding?.scope, { accountLifetime: props.binding });
    const answer = React.useCallback<AnswerOffer>(async (row, response) => {
        await executeValue(EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1, { runId: row.runId, ...response },
            { executionRunTargetMachineId: row.machineId });
    }, [executeValue]);
    return <>{props.offers.map(row => <ReviewRunQuestionCard key={row.key} row={row}
        serverId={props.binding?.scope.serverId} answer={props.canAnswer && ready ? answer : undefined} />)}</>;
}
