import * as React from 'react';
import type { AgentSessionCompactionCapability, AgentSessionCompactionAvailabilityV1 } from '@happier-dev/protocol/plugins/agents';
import type { ActiveSuggestionsHandler } from '@/components/autocomplete/useActiveSuggestions';
import { listCurrentComposerReferences, type ComposerReferenceSearchHost, type ComposerSuggestionKindId } from '@/components/autocomplete/composerSuggestionKinds';
import type { ComposerSuggestionTrigger } from '@/components/autocomplete/composerSuggestionGrammar';
import type { PluginContributedActionDescriptor } from '@/components/plugins/actions/pluginContributedActionController';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SkillComposerSource } from '@/sync/domains/skills/skillComposerGroups';
import { resolveSessionComposerSuggestions } from './sessionComposerSuggestions';
import { useSessionSelector } from '@/sync/store/hooks';

/** Keep each active query tied to the native source and declared references it actually consumes. */
export function useSessionComposerSuggestions(options: Readonly<{
    sessionId: string;
    sessionAddress?: SessionAddress | null;
    /** The Session's Account: its Discussions answer `@`, its installed packs `:shortcode:`. */
    accountLifetime: ServerAccountScopeLifetime | null;
    kinds: readonly ComposerSuggestionKindId[];
    expressionAttachments?: boolean;
    composerReferenceHost: ComposerReferenceSearchHost | null;
    actionController: Readonly<{ listSlashCommands(): readonly PluginContributedActionDescriptor[] }>;
    skillSource: SkillComposerSource | null;
    compaction?: AgentSessionCompactionCapability | null;
    compactionAvailability?: AgentSessionCompactionAvailabilityV1;
}>): Readonly<Record<ComposerSuggestionTrigger, ActiveSuggestionsHandler>> {
    const { sessionId, sessionAddress, accountLifetime, kinds, expressionAttachments, composerReferenceHost, actionController, skillSource, compaction, compactionAvailability } = options;
    const nativeSkillChange = useSessionSelector(sessionId, undefined,
        session => kinds.includes('skill') ? session?.agentState?.nativeCatalogChangesV1?.skills : undefined);
    const references = React.useMemo(() => composerReferenceHost && kinds.includes('composerReference')
        ? listCurrentComposerReferences(composerReferenceHost.projection) : [], [composerReferenceHost, kinds]);
    const atHost = references.some(({ presentation }) => presentation.triggers.includes('@')) ? composerReferenceHost : null;
    const skillHost = references.some(({ presentation }) => presentation.triggers.includes('$')) ? composerReferenceHost : null;
    const slashHost = references.some(({ presentation }) => presentation.triggers.includes('/')) ? composerReferenceHost : null;
    const at = React.useCallback<ActiveSuggestionsHandler>((query, signal, onUpdate) => resolveSessionComposerSuggestions(sessionAddress ?? sessionId, query, {
        kinds, signal, onUpdate, accountLifetime, composerReferenceHost: atHost,
    }), [sessionAddress, sessionId, kinds, accountLifetime, atHost]);
    const skill = React.useCallback<ActiveSuggestionsHandler>((query, signal, onUpdate) => resolveSessionComposerSuggestions(sessionId, query, {
        kinds, signal, onUpdate, composerReferenceHost: skillHost, skillSource,
    }), [sessionId, kinds, skillHost, skillSource, nativeSkillChange]);
    const slash = React.useCallback<ActiveSuggestionsHandler>((query, signal, onUpdate) => resolveSessionComposerSuggestions(sessionId, query, {
        kinds, signal, onUpdate, accountLifetime, composerReferenceHost: slashHost, contributedActions: actionController.listSlashCommands(),
        compaction,
        compactionAvailability,
    }), [sessionId, kinds, accountLifetime, slashHost, actionController, compaction, compactionAvailability]);
    // `:shortcode:` reads the bundled Unicode catalog and the Session Account's installed packs.
    const expression = React.useCallback<ActiveSuggestionsHandler>((query, signal, onUpdate) => resolveSessionComposerSuggestions(sessionId, query, {
        kinds, signal, onUpdate, composerReferenceHost: null, accountLifetime, expressionAttachments,
    }), [sessionId, kinds, accountLifetime, expressionAttachments]);
    return React.useMemo(() => ({ '@': at, '$': skill, '/': slash, ':': expression }), [at, skill, slash, expression]);
}
