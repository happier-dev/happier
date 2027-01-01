import type { ToolCall } from '@happier-dev/session-core/messages';
import type { Metadata } from '@happier-dev/session-core/state';
import { normalizeToolCallForRendering } from '@happier-dev/session-core/tools';
import { resolveToolHeaderTextPresentation } from '@/components/tools/shell/presentation/resolveToolHeaderTextPresentation';
import { resolveToolInlineErrorDisplay } from '@/components/tools/shell/presentation/resolveToolInlineErrorDisplay';
import { getToolDisplayTextProjector } from './_registry';
import { toolTextBlock, type ToolDisplayTextBlock, type ToolDisplayTextContext } from './toolDisplayTextTypes';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import type { Settings } from '@/sync/domains/settings/settings';
import { deriveToolMessageDisplay } from '@/components/sessions/transcript/toolCalls/deriveToolMessageDisplay';
import { applyLoadedToolOutput } from '@/components/tools/shell/views/useDetachedToolOutput';
import type { SessionToolOutputRead } from '@/sync/api/session/sessionToolOutput';
import {
    formatTranscriptProjectCommandStartTitle,
    readTranscriptProjectCommandCall,
} from '@/components/sessions/transcript/references/transcriptProjectCommandReference';
import { isRaisedQuestion } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { projectTurnChangesCardDisplayText } from '@/components/sessions/files/turnChanges/turnChangesCardDisplayText';

export type ToolFindTextContext = ToolDisplayTextContext & Readonly<{
    metadata?: Metadata | null;
    historicalAgentId?: string | null;
    permissionDisabledReason?: TranscriptPermissionDisabledReason;
    toolViewTimelineChromeMode?: Settings['toolViewTimelineChromeMode'];
    canOpenFiles?: boolean;
    canNavigate?: boolean;
    loadedToolOutput?: Extract<SessionToolOutputRead, { status: 'available' }>;
}>;

/** Project the transcript display owner: a turn recap, or the normalized tool shell and body. */
export function projectToolFindText(tool: ToolCall, context: ToolFindTextContext = {}): readonly ToolDisplayTextBlock[] {
    const { turnChanges } = deriveToolMessageDisplay({ tool });
    if (turnChanges) return projectTurnChangesCardDisplayText(turnChanges.files, turnChanges.agentFileCount);
    const normalized = normalizeToolCallForRendering(applyLoadedToolOutput(tool, context.loadedToolOutput));
    const header = resolveToolHeaderTextPresentation({
        tool: normalized,
        metadata: context.metadata ?? null,
        messages: context.messages,
    });
    const projectCommand = context.toolViewTimelineChromeMode === 'activity_feed'
        ? readTranscriptProjectCommandCall(normalized)
        : null;
    const title = projectCommand?.kind === 'start'
        ? formatTranscriptProjectCommandStartTitle(projectCommand)
        : header.title;
    if (context.toolViewTimelineChromeMode === 'activity_feed' && isRaisedQuestion(normalized)) {
        return getToolDisplayTextProjector(header.normalizedToolName)(normalized, context.metadata ?? null, { ...context, questionStandsAlone: true });
    }
    const blocks: ToolDisplayTextBlock[] = [{ id: 'tool-title', text: title, format: 'plain', kind: 'toolTitle' }];
    // Question and answer matches reveal their body blocks, including when a title-only tool is closed.
    if (header.normalizedToolName !== 'AskUserQuestion' && header.subtitle) {
        blocks.push({ id: 'tool-subtitle', text: header.subtitle, format: 'plain', kind: 'toolTitle' });
    }
    if (header.statusText) blocks.push({ id: 'tool-status', text: header.statusText, format: 'plain', kind: 'toolTitle' });
    const errors = resolveToolInlineErrorDisplay({
        tool: normalized,
        normalizedToolName: header.normalizedToolName,
        metadata: context.metadata ?? null,
        historicalAgentId: context.historicalAgentId,
        permissionDisabledReason: context.permissionDisabledReason,
    });
    if (errors.override) return [...blocks, ...toolTextBlock('tool-error-override', errors.override)];
    return [
        ...blocks,
        ...getToolDisplayTextProjector(header.normalizedToolName)(normalized, context.metadata ?? null, context),
        ...toolTextBlock('tool-error-append', errors.append),
    ];
}
