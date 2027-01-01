import * as React from 'react';
import { toStructuredQuestionPermissionInput } from '@happier-dev/protocol/plugins/interactions/transientV1';
import type { ExecutionRunGetResponse } from '@happier-dev/protocol/execution/runs/responseSchemas';

import { UserActionPromptCard } from '@/components/tools/shell/userActions/UserActionPromptCard';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { PermissionPromptCard } from './PermissionPromptCard';
import type { ExecutionRunPromptResponseTarget } from './executionRunPromptResponseTarget';

export function toExecutionRunQuestionPrompt(offer: NonNullable<ExecutionRunGetResponse['questionOffers']>[number]): PendingPermissionRequest {
    return {
        id: offer.requestId,
        tool: 'AskUserQuestion',
        kind: 'user_action',
        arguments: toStructuredQuestionPermissionInput(offer),
        createdAt: null,
    };
}

export const ExecutionRunPromptCard = React.memo(function ExecutionRunPromptCard(props: Readonly<{
    request: PendingPermissionRequest;
    executionRun: ExecutionRunPromptResponseTarget;
    serverId?: string;
    canApprovePermissions: boolean;
    disabledReason?: TranscriptPermissionDisabledReason;
}>) {
    const Card = props.request.kind === 'user_action' ? UserActionPromptCard : PermissionPromptCard;
    return <Card {...props} location={null} metadata={null} />;
});
