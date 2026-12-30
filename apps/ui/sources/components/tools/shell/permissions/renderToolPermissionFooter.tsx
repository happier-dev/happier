import type { ComponentProps } from 'react';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { shouldShowGenericPermissionPromptForRequest } from '@/utils/sessions/permissions/permissionPromptPolicy';
import { Text } from '@/components/ui/text/Text';
import { PlanChangeMessage } from '@/components/sessions/plans/PlanChangeMessage';
import { readOfferedPlanRevisionText } from '@/components/sessions/plans/offeredPlanAnswer';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';
import { PermissionFooter } from './PermissionFooter';
import { PendingPromptPointer } from './PendingPromptPointer';

type ToolPermissionFooterInput = Pick<ComponentProps<typeof PermissionFooter>,
    'toolName' | 'serverId' | 'messageId' | 'metadata' | 'canApprovePermissions' | 'disabledReason'> & Readonly<{
    tool: ToolCall;
    sessionId?: string | null;
    showPrompt: boolean;
    /** The row's inset when the transcript does not answer this waiting prompt: the row then only points to where it is answered. */
    composerPointer?: 'timeline' | 'card';
}>;

/** The pending prompt may live elsewhere. Its recorded response belongs on the tool. */
export function renderToolPermissionFooter({ tool, sessionId, showPrompt, composerPointer, ...props }: ToolPermissionFooterInput) {
    const permission = tool.permission;
    if (!permission || !sessionId) return null;

    const { nativeChoice, nativeChoices } = permission;
    const planChange = readOfferedPlanRevisionText(tool);
    if (planChange) return <PlanChangeMessage text={planChange} />;
    const feedback = permission.status === 'denied' && normalizeToolNameForView(tool.name) !== 'ExitPlanMode'
        ? nativeChoice?.feedback : undefined;
    if (feedback) {
        return <Text selectable variant="body" testID="tool-permission-feedback">
            {feedback}
        </Text>;
    }
    const hasCatalogReceipt = permission.status === 'approved' && permission.mcpTool !== undefined && nativeChoice !== undefined
        && nativeChoices?.requirementId === nativeChoice.requirementId
        && nativeChoices.choices.some(choice => choice.id === nativeChoice.choiceId && choice.followUp !== undefined);
    const genericPrompt = shouldShowGenericPermissionPromptForRequest({ toolName: tool.name, requestKind: permission.kind });
    if (!hasCatalogReceipt && !showPrompt && composerPointer && genericPrompt) {
        return <PendingPromptPointer testID="permission-pending-pointer" inset={composerPointer} sessionId={sessionId} requestId={permission.id}
            canAnswer={props.canApprovePermissions} />;
    }
    if (!hasCatalogReceipt && !(showPrompt && genericPrompt)) return null;

    return <PermissionFooter {...props} permission={permission} sessionId={sessionId} toolInput={tool.input} />;
}
