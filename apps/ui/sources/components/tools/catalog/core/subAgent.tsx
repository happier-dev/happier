import type { Metadata } from '@/sync/domains/state/storageTypes';
import type { ToolCall, Message } from '@/sync/domains/messages/messageTypes';
import { ICON_TASK } from '../icons';
import type { KnownToolDefinition } from '../_types';
import { SubAgentInputV2Schema, TaskInputV2Schema } from '@happier-dev/protocol';
import { isSubAgentLaunchReceipt, isSubAgentRunOutcomeUnknown } from '@happier-dev/protocol/tools/v2';
import { t } from '@/text';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { resolveSubagentToolPresentation } from './subAgentPresentation';

const subAgentToolDefinition = {
        title: (opts: { metadata: Metadata | null, tool: ToolCall }) => resolveSubagentToolPresentation(opts).title,
        icon: (size: number, color: string, opts?: { metadata: Metadata | null, tool: ToolCall }) => {
            const agentId = opts ? resolveSubagentToolPresentation(opts).iconAgentId : null;
            return agentId ? <AgentIcon agentId={agentId} size={size} /> : ICON_TASK(size, color);
        },
        isMutable: true,
        extractStatus: ({ tool }: { tool: ToolCall }) => {
            if (tool.state !== 'completed') return null;
            if (isSubAgentLaunchReceipt(tool.result)) return t('tools.taskLikeSummary.submitted');
            if (isSubAgentRunOutcomeUnknown(tool.result)) return t('session.agentActivity.status.unknown');
            return null;
        },
        extractSubtitle: (opts: { metadata: Metadata | null, tool: ToolCall }) => {
            const raw = (opts.tool.input as any)?.description;
            const description = typeof raw === 'string' ? raw.trim() : '';
            return description.length > 0 ? description : null;
        },
        minimal: (opts: { metadata: Metadata | null, tool: ToolCall, messages?: Message[] }) => {
            // Check if there would be any filtered tasks
            const messages = opts.messages || [];
            for (let m of messages) {
                if (m.kind === 'tool-call' &&
                    (m.tool.state === 'running' || m.tool.state === 'completed' || m.tool.state === 'error')) {
                    return false; // Has active sub-tasks, show expanded
                }
            }
            return true; // No active sub-tasks, render as minimal
        },
        input: SubAgentInputV2Schema,
    } satisfies KnownToolDefinition;

export const coreSubAgentTools = {
    'SubAgent': subAgentToolDefinition,
    'Task': { ...subAgentToolDefinition, input: TaskInputV2Schema },
} satisfies Record<string, KnownToolDefinition>;
