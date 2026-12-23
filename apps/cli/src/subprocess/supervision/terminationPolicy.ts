import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';

/** Existing supervisor grace before escalation, shared by target workspace streams. */
export const PROCESS_TERMINATION_GRACE_MS = 100;

/** Claude Code gives an in-flight sign-in renewal about two seconds after SIGTERM to save. */
const CLAUDE_ROOT_EXIT_GRACE_MS = 3_000;

export function resolveNativeAgentRootExitGraceMs(agentId: string): number | undefined {
    return process.platform !== 'win32' && areSameAgentRoutingIdentityV1(agentId, 'claude')
        ? CLAUDE_ROOT_EXIT_GRACE_MS : undefined;
}
