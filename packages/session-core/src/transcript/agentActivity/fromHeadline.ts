import { resolveAgentActivityEntryAgentHandle } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityEntryId';
import type { SessionAgentActivityEntryV1 } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityEntryV1';
import type { SessionAgentActivityHeadlineV1 } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';

import { toAgentActivityEntryKind, type AgentActivityHeadlineEntry } from './types.js';

/**
 * The published agent-activity headline, read as roster entries.
 *
 * This is the source cold open rests on: the headline lives in session metadata, so it arrives with
 * the session itself and is complete regardless of how much transcript has paged in. Everything
 * here is a straight projection — no ordering, no bounding, no invention. Ordering already happened
 * at the producer through the shared protocol owner (`activityHeadlineOrdering`), and re-deciding it
 * here would be a second ordering owner.
 *
 * Active entries come before recent ones because that is the order the producer published them in
 * and the merge preserves input order.
 */

function toHeadlineEntry(entry: SessionAgentActivityEntryV1): AgentActivityHeadlineEntry {
    return {
        id: entry.entryId,
        kind: toAgentActivityEntryKind(entry.kind),
        // Resolved through the protocol owner, never parsed locally: the join is only safe while
        // exactly one module knows how an entry id is spelled.
        handle: resolveAgentActivityEntryAgentHandle(entry.entryId),
        status: entry.status,
        title: entry.title,
        startedAtMs: entry.startedAt ?? null,
        updatedAtMs: entry.updatedAt,
        parentId: entry.parentId ?? null,
        runId: entry.runId ?? null,
        sidechainId: entry.sidechainId ?? null,
    };
}

/**
 * Sessions stored before each subagent became its own row can still carry one run that grouped them.
 * It is not work of its own, and the subagents themselves are in the transcript.
 */
const RETIRED_SUBAGENT_GROUP_RUN_ID = 'implicit:agent-activity';

export function deriveHeadlineAgentActivityEntries(
    headline: SessionAgentActivityHeadlineV1 | null | undefined,
): readonly AgentActivityHeadlineEntry[] {
    if (!headline) return [];
    return [...headline.activeEntries, ...(headline.recentEntries ?? [])]
        .filter((entry) => entry.runId !== RETIRED_SUBAGENT_GROUP_RUN_ID)
        .map(toHeadlineEntry);
}
