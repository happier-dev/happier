/** @moduleRealm daemon */
export { readSessionInputPromptUserTextV1, createExternalSessionContentMatchSnippet, runWithSessionInputPromptUserTextReader } from './promptDisplay.js';
export {
    findExternalSessionContentMatchRange,
} from '@happier-dev/protocol/sessions/external/contentSearchMatch';
import {
    deriveExternalSessionActivity as deriveAgentsExternalSessionActivity,
} from '@happier-dev/agents/runtime/surfaces';

export {
    compareExternalSessionCandidatePrecedence,
    resolveExternalSessionCandidateIdentityKey,
} from './external/candidatePrecedence.js';

export const deriveExternalSessionActivity: (
    params: Readonly<{
        updatedAtMs: number | null | undefined;
        env?: Readonly<Record<string, string | undefined>>;
        nowMs?: number;
    }>,
) => 'running' | 'active_recently' | 'idle' | 'unknown' = deriveAgentsExternalSessionActivity;

export { projectExternalSessionCandidateTitle } from '@happier-dev/protocol/sessions/external/daemonRpcV1';

/** System context can advance native history without becoming a conversation row. */
export function isExternalSessionSystemRole(role: unknown): role is 'system' {
    return role === 'system';
}
