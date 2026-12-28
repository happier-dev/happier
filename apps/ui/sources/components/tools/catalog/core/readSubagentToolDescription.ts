import { readSubAgentToolResultRecord } from '@happier-dev/protocol/tools/v2';

export function readSubagentToolDescription(input: unknown): string | null {
    const description = readSubAgentToolResultRecord(input)?.description;
    return typeof description === 'string' ? description.trim() || null : null;
}
