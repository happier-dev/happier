import { readSubAgentToolResultRecord } from '@happier-dev/protocol/tools/v2';

/** The type named by the native tool call, not the parent Agent or a guessed default. */
export function readNativeSubagentType(value: unknown): string | null {
    const input = readSubAgentToolResultRecord(value);
    for (const candidate of [input?.subagent_type, input?.agent_type]) {
        if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    }
    return null;
}
