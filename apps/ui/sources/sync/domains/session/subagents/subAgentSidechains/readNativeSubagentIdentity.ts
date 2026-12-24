import type { ToolCall } from '@/sync/domains/messages/messageTypes';

export function readNativeSubagentIdentity(tool: ToolCall): Readonly<{ type: string | null; modelId: string | null }> {
    const input: unknown = tool.input;
    const fields = input && typeof input === 'object' && !Array.isArray(input)
        ? input as Record<string, unknown> : null;
    const type = [fields?.subagent_type, fields?.agent_type, fields?.role, fields?.nickname]
        .map(readIdentityString).find(value => value !== null) ?? null;
    const modelId = readIdentityString(tool.subagentModelId);
    return { type, modelId };
}

function readIdentityString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    return text.length > 0 && text.length <= 512 ? text : null;
}
