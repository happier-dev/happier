import type { DirectTranscriptRawMessageV1 } from '@happier-dev/protocol';

import { normalizeRawMessage, type NormalizedMessage } from '@/sync/typesRaw';

export function normalizeDirectTranscriptMessages(items: ReadonlyArray<DirectTranscriptRawMessageV1>, agentId?: string): NormalizedMessage[] {
    const out: NormalizedMessage[] = [];
    for (const item of items) {
        const normalized = normalizeRawMessage(
            item.id,
            typeof item.localId === 'string' ? item.localId : null,
            item.createdAtMs,
            item.raw,
            { agentId, messageRole: item.messageRole ?? undefined },
        );
        if (normalized) out.push(normalized);
    }
    return out;
}
