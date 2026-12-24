import { NEW_SESSIONS_CAN_BE_DIRECT_V1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';

import { getAgentBehavior } from '@/agents/catalog/catalog';

export type NewSessionTranscriptStorage = 'persisted' | 'direct';

type DirectTranscriptStorageSettings = Readonly<Record<string, unknown>>;

/**
 * Whether New Session can offer Direct for this Agent. The start's owner decides whether any new
 * Session can be Direct (none can yet); only then does the Agent's own declaration count.
 *
 * `getAgentBehavior` reads that declaration: a bundled Agent's default behavior is built
 * from its own session-storage facts (and refined by its generated descriptor),
 * and an installed Agent's projected `plugin.ui.v1` descriptor is read by the
 * same interpreter. An Agent that declares nothing keeps the neutral
 * fail-closed floor, so this is never a bundled-only capability.
 */
export function supportsDirectTranscriptStorageForNewSession(params: Readonly<{
    agentId: string;
    /**
     * The machine that will run the Session. An installed Agent's storage
     * declaration is a per-machine fact, so a caller that knows the machine
     * reads that machine's declaration instead of borrowing another one's.
     * Omitted only by Account-wide surfaces where every machine's declaration
     * is equally applicable.
     */
    machineId?: string | null;
    settings: DirectTranscriptStorageSettings;
}>): boolean {
    if (!NEW_SESSIONS_CAN_BE_DIRECT_V1) return false;
    const supportsTranscriptStorageMode = getAgentBehavior(params.agentId, params.machineId).newSession?.supportsTranscriptStorageMode;
    return supportsTranscriptStorageMode?.({
        agentId: params.agentId,
        settings: params.settings,
        storageMode: 'direct',
    }) === true;
}
