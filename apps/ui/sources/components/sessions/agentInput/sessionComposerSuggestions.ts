import type {
    AutocompleteSuggestion,
    AutocompleteSuggestionUpdate,
} from '@/components/autocomplete/autocompleteTypes';
import type { AgentSessionCompactionCapability, AgentSessionCompactionAvailabilityV1 } from '@happier-dev/protocol/plugins/agents';
import type {
    ComposerReferenceSearchHost,
    ComposerSuggestionKindId,
} from '@/components/autocomplete/composerSuggestionKinds';
import { getSuggestions } from '@/components/autocomplete/suggestions';
import type { PluginContributedActionDescriptor } from '@/components/plugins/actions/pluginContributedActionController';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveWorkspaceTargetForSession } from '@/sync/domains/session/resolveWorkspaceTargetForSession';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SkillComposerSource } from '@/sync/domains/skills/skillComposerGroups';

/**
 * How a composer attached to an EXISTING session asks for suggestions.
 *
 * Each host supplies its eligible kinds and the address it opened. The Session's workspace
 * determines the Machine and folder for file suggestions.
 *
 * That is deliberate rather than tidy. `workspace` is optional on `getSuggestions` (the
 * new-session composer legitimately has no folder yet), so a host that resolved the scope
 * itself could silently stop passing it and the only symptom would be an empty `@` picker
 * with no test signal anywhere. Hosts cannot forget what they never pass.
 */
export function resolveSessionComposerSuggestions(
    session: SessionAddress | string,
    query: string,
    options: Readonly<{
        kinds: readonly ComposerSuggestionKindId[];
        expressionAttachments?: boolean;
        signal: AbortSignal;
        /** The Session's Account, for its Discussions, installed expression packs and saved commands. */
        accountLifetime?: ServerAccountScopeLifetime | null;
        composerReferenceHost?: ComposerReferenceSearchHost | null;
        contributedActions?: readonly PluginContributedActionDescriptor[];
        compaction?: AgentSessionCompactionCapability | null;
        compactionAvailability?: AgentSessionCompactionAvailabilityV1;
        /** The library/Found source for `$`; hosts without the Session capabilities owner omit it. */
        skillSource?: SkillComposerSource | null;
        onUpdate?: AutocompleteSuggestionUpdate;
    }>,
): Promise<AutocompleteSuggestion[]> {
    return getSuggestions(typeof session === 'string' ? session : session.sessionId, query, {
        kinds: options.kinds,
        expressionAttachments: options.expressionAttachments,
        // Files are workspace state, not session state: the session supplies the machine and
        // the folder, and the search is addressed by those. Resolved per call, not captured,
        // so a session that only becomes resolvable mid-composition starts offering files
        // without needing the host to rerender.
        workspace: resolveWorkspaceTargetForSession(session),
        serverId: typeof session === 'string' ? null : session.serverId,
        signal: options.signal,
        accountLifetime: options.accountLifetime,
        composerReferenceHost: options.composerReferenceHost,
        contributedActions: options.contributedActions,
        compaction: options.compaction,
        compactionAvailability: options.compactionAvailability,
        skillSource: options.skillSource,
        onUpdate: options.onUpdate,
    });
}
