import type { ToolCall } from '@happier-dev/session-core/messages';
import { resolveToolStatusIndicatorKind as resolveStoredToolStatusIndicatorKind, type DeclinedApprovalDisposition, type ToolStatusIndicatorKind } from '@happier-dev/session-core/tools';

import { isDesignBuildSaveHandedToPerson } from '@/components/sessions/transcript/references/designBuildActionResultModel';

export type { ToolStatusIndicatorKind, DeclinedApprovalDisposition };

/** A call handed to the person claims neither success nor failure: its card says what is open or what was saved. */
export function resolveToolStatusIndicatorKind(
    tool: ToolCall,
    declinedApproval: DeclinedApprovalDisposition | null = null,
): ToolStatusIndicatorKind {
    const kind = resolveStoredToolStatusIndicatorKind(tool, declinedApproval);
    return kind === 'error' && isDesignBuildSaveHandedToPerson(tool) ? 'none' : kind;
}
