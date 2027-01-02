import { createKnownToolTitle } from '../toolTitles';
import type { Metadata } from '@happier-dev/session-core/state';
import type { ToolCall } from "@happier-dev/session-core/messages";
import { ICON_TASK } from '../icons';
import type { KnownToolDefinition } from '../_types';
import { SubAgentRunInputV2Schema } from '@happier-dev/protocol/tools/v2/schemas';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { resolveSubagentToolPresentation } from './subAgentPresentation';
import { isRunStoppedWithoutReason, presentRunFailure } from '@/components/tools/renderers/workflow/subAgentRunFailure';

export const coreSubAgentRunTools = {
    SubAgentRun: {
        title: createKnownToolTitle("SubAgentRun"),
        icon: (size: number, color: string, opts?: { metadata: Metadata | null; tool: ToolCall }) => {
            const agentId = opts ? resolveSubagentToolPresentation(opts).iconAgentId : null;
            return agentId ? <AgentIcon agentId={agentId} size={size} /> : ICON_TASK(size, color);
        },
        isMutable: true,
        extractSubtitle: (opts: { metadata: Metadata | null; tool: ToolCall }) => {
            const input = opts.tool.input as any;
            const rawLabel = typeof input?.label === 'string' ? input.label : null;
            const label = rawLabel ? rawLabel.trim() : '';
            if (label) return label;

            const desc = typeof opts.tool.description === 'string' ? opts.tool.description.trim() : '';
            if (desc) return desc;

            // A failed Run's summary is its executor's code; its row reads the Run's own sentence.
            const failure = presentRunFailure(opts.tool);
            if (failure) return failure.split('\n')[0]!;

            if (isRunStoppedWithoutReason(opts.tool.result)) return null;

            const summary = typeof (opts.tool.result as any)?.summary === 'string' ? String((opts.tool.result as any).summary).trim() : '';
            if (summary) return summary;

            const intent = typeof input?.intent === 'string' ? input.intent.trim() : '';
            if (intent === 'scm_diff_summary') return null;
            const backendId = typeof input?.backendId === 'string' ? input.backendId.trim() : '';
            if (intent && backendId) return `${intent} · ${backendId}`;
            if (intent) return intent;
            if (backendId) return backendId;

            return null;
        },
        input: SubAgentRunInputV2Schema,
    },
} satisfies Record<string, KnownToolDefinition>;
