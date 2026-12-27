import type { ToolCall } from '@/sync/domains/messages/messageTypes';

export function readNativeSubagentIdentity(tool: ToolCall): Readonly<{ type: string | null; modelId: string | null; threadId: string | null }> {
    const input: unknown = tool.input;
    const fields = input && typeof input === 'object' && !Array.isArray(input)
        ? input as Record<string, unknown> : null;
    const type = [fields?.subagent_type, fields?.agent_type, fields?.role, fields?.nickname]
        .map(readIdentityString).find(value => value !== null) ?? null;
    const threadId = tool.name === 'SubAgent' ? readIdentityString(fields?.threadId) : null;
    const childModelId = threadId
        ? [fields?.model, fields?.modelId, fields?.model_id].map(readIdentityString).find(value => value !== null) ?? null
        : null;
    return { type, modelId: readIdentityString(tool.subagentModelId) ?? childModelId, threadId };
}

function readIdentityString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    return text || null;
}
