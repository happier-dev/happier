/**
 * Suggestion commands functionality for slash commands
 * Reads commands directly from session metadata storage
 */

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readLastSessionSideQuestion } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions';
import type { SessionSideQuestionTarget } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionUiState';
import Fuse from 'fuse.js';
import { evaluateAgentSessionCompactionAvailability, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import type { AgentSessionCompactionCapability, AgentSessionCompactionAvailabilityV1 } from '@happier-dev/protocol/plugins/agents';
import { isPromptInvocationAvailable, PromptInvocationsV1Schema, type PromptInvocationsV1 } from '@happier-dev/protocol/prompts/library/promptInvocationsV1';
import { listActionSpecs } from '@happier-dev/protocol/actions/actionSpecs';
import { REVIEW_QA_SLASH_TOKEN_V1 } from '@happier-dev/protocol/actions/specs/reviews';
import { normalizeSlashCommandName } from '@happier-dev/protocol/sessions/slashCommands';
import { storage } from '../state/storage';
import { isActionEnabledInState } from '@/sync/domains/settings/actionsSettings';
import { getPreferredLanguage, t } from '@/text';
import { getLocaleBundleRevision } from '@/text/localeBundlesSync';
import { resolveActionTitle } from '@/text/actionTitles';
import { BUILT_IN_PROMPTS } from './slashCommands/builtInPrompts';
import type { PromptInvocationSuggestionMetadata } from './slashCommands/promptInvocationSuggestion';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { PluginContributedActionDescriptor } from '@/components/plugins/actions/pluginContributedActionController';

export interface CommandItem {
    /** Stable source-local row identity; command text alone is not unique for qualified Action aliases. */
    key?: string;
    command: string;        // The command without slash (e.g., "compact")
    description?: string;   // Optional description of what the command does
    /** Search-only aliases that must not change a collision row's displayed spelling. */
    searchTerms?: readonly string[];
    promptInvocation?: PromptInvocationSuggestionMetadata;
    sideQuestionRecall?: SessionSideQuestionTarget;
    /** Controller-admitted Action carried through the incumbent slash picker. */
    pluginContributedAction?: PluginContributedActionDescriptor;
}

export interface SearchOptions {
    /** Effective opened-runtime descriptor; absence suppresses only Happier's compact default. */
    compaction?: AgentSessionCompactionCapability | null;
    compactionAvailability?: AgentSessionCompactionAvailabilityV1;
    /** Admitted Account catalog value; absence is not permission to read Settings. */
    invocations?: PromptInvocationsV1 | null;
    accountScope?: ServerAccountScope;
    nativeCommands?: readonly Pick<CommandItem, 'command' | 'description'>[];
    limit?: number;
    threshold?: number;
    /** Current session composer Action descriptors, owned and filtered by its controller. */
    contributedActions?: readonly PluginContributedActionDescriptor[];
}

// Descriptions resolve when the list is built, so they follow the
// reader's current language rather than the one loaded when this module was first imported.
function buildDefaultCommands(compaction: AgentSessionCompactionAvailabilityV1, hasSession: boolean): CommandItem[] {
    return [
        ...(compaction.status === 'supported' ? [{ command: 'compact', description: t('agentInput.commands.compact') }] : []),
        ...(hasSession ? [{ command: 'clear', description: t('agentInput.commands.clear') }] : []),
        { command: 'goal', description: t('session.workState.commandDescription') },
    ];
}

/** An Action's slash command reads as its localized Action title (the one title owner). */
function describeActionSlashToken(token: string, spec: Readonly<{ id: string; title: string }>): string {
    if (token === '/pet' || token === '/h.pet') return t('commandPalette.pets.chooseSubtitle');
    if (token === REVIEW_QA_SLASH_TOKEN_V1) return t('reviewWalkthrough.start.tryIt.runQa');
    return resolveActionTitle(spec.id, spec);
}

const parsedPromptInvocationsCache = new WeakMap<object, readonly PromptInvocationsV1['entries'][number][] | null>();

function readValidatedPromptInvocationEntries(
    invocations: PromptInvocationsV1 | null | undefined,
): readonly PromptInvocationsV1['entries'][number][] | null {
    if (!invocations || typeof invocations !== 'object') return null;
    const cached = parsedPromptInvocationsCache.get(invocations);
    if (cached !== undefined) return cached;
    const parsed = PromptInvocationsV1Schema.def.innerType.safeParse(invocations);
    const entries = parsed.success ? parsed.data.entries : null;
    parsedPromptInvocationsCache.set(invocations, entries);
    return entries;
}

function buildActionSlashCommands(state: any, seen: Set<string>): CommandItem[] {
    const out: CommandItem[] = [];
    for (const spec of listActionSpecs()) {
        if (spec.surfaces.ui !== true) continue;
        if (!isActionEnabledInState(state as any, spec.id, { surface: 'ui', placement: 'slash_command' })) continue;
        const tokens = spec.slash?.tokens ?? [];
        for (const token of tokens) {
            if (typeof token !== 'string') continue;
            if (!token.startsWith('/')) continue;
            const command = token.slice(1);
            if (command.trim().length === 0) continue;
            if (seen.has(command)) continue;
            seen.add(command);
            out.push({
                command,
                description: describeActionSlashToken(token, spec),
            });
        }
    }
    return out;
}

function buildPromptInvocationSlashCommands(invocations: PromptInvocationsV1 | null | undefined, sessionId: string | null): CommandItem[] {
    const out: CommandItem[] = [];
    const entries = readValidatedPromptInvocationEntries(invocations);
    if (!entries) return out;
    for (const entry of entries) {
        if (!isPromptInvocationAvailable(entry, { sessionId })) continue;
        out.push({
            command: entry.token.slice(1),
            description: entry.title,
            promptInvocation: {
                invocationId: entry.id,
                token: entry.token,
                targetArtifactId: entry.target.artifactId,
                ...(entry.target.serverId ? { targetServerId: entry.target.serverId } : {}),
                behavior: entry.behavior,
                allowArgs: entry.allowArgs,
            },
        });
    }

    return out;
}

function buildBuiltInPromptSlashCommands(): CommandItem[] {
    return BUILT_IN_PROMPTS.map((prompt) => ({
        command: prompt.token.startsWith('/') ? prompt.token.slice(1) : prompt.token,
        description: prompt.title,
    })).filter((command) => command.command.trim().length > 0);
}

function compareStrings(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Adds controller-admitted external Actions to the incumbent multi-source slash
 * catalog. Native and prompt commands retain their raw token and behavior; an
 * Action never wins a registration-order collision, so its row uses the stable
 * qualified Action spelling instead.
 */
function buildContributedActionSlashCommands(
    existingCommands: readonly CommandItem[],
    contributedActions: readonly PluginContributedActionDescriptor[],
): CommandItem[] {
    const nativeCommands = new Set(existingCommands.map((command) => command.command));
    const candidates: Array<Readonly<{
        action: PluginContributedActionDescriptor;
        token: string;
        rawCommand: string;
    }>> = [];
    for (const action of contributedActions) {
        for (const token of action.slash?.tokens ?? []) {
            if (!token.startsWith('/') || token.length <= 1) continue;
            candidates.push({ action, token, rawCommand: token.slice(1) });
        }
    }
    candidates.sort((left, right) => (
        compareStrings(left.action.qualifiedActionId, right.action.qualifiedActionId)
        || compareStrings(left.token, right.token)
    ));
    const candidateCounts = new Map<string, number>();
    for (const candidate of candidates) {
        candidateCounts.set(
            candidate.rawCommand,
            (candidateCounts.get(candidate.rawCommand) ?? 0) + 1,
        );
    }
    const collidingActionIdentities = new Set<string>();
    for (const candidate of candidates) {
        const actionIdentity = `${candidate.action.identity.pluginId}\u0000${candidate.action.identity.localId}`;
        if (
            nativeCommands.has(candidate.rawCommand)
            || (candidateCounts.get(candidate.rawCommand) ?? 0) > 1
        ) {
            collidingActionIdentities.add(actionIdentity);
        }
    }

    const rowsByActionIdentity = new Map<string, {
        action: PluginContributedActionDescriptor;
        command: string;
        rawCommands: string[];
    }>();
    for (const candidate of candidates) {
        const actionIdentity = `${candidate.action.identity.pluginId}\u0000${candidate.action.identity.localId}`;
        const command = collidingActionIdentities.has(actionIdentity)
            ? candidate.action.qualifiedActionId
            : candidate.rawCommand;
        const existing = rowsByActionIdentity.get(actionIdentity);
        if (existing) {
            if (!existing.rawCommands.includes(candidate.rawCommand)) {
                existing.rawCommands.push(candidate.rawCommand);
            }
            continue;
        }
        rowsByActionIdentity.set(actionIdentity, {
            action: candidate.action,
            command,
            rawCommands: [candidate.rawCommand],
        });
    }

    return [...rowsByActionIdentity.values()].map((row) => {
        const baseDescription = row.action.description ?? row.action.title;
        return {
            key: `plugin-action:${row.action.qualifiedActionId}`,
            command: row.command,
            ...(baseDescription ? { description: baseDescription } : {}),
            searchTerms: [...row.rawCommands, row.action.qualifiedActionId],
            pluginContributedAction: row.action,
        };
    });
}

// Descriptions for commands an Agent advertises without one of its own.
const COMMAND_DESCRIPTIONS: Readonly<Record<string, () => string>> = {
    compact: () => t('agentInput.commands.compact'),
    clear: () => t('agentInput.commands.clear'),
    help: () => t('agentInput.commands.help'),
    reset: () => t('agentInput.commands.reset'),
    export: () => t('agentInput.commands.export'),
    debug: () => t('agentInput.commands.debug'),
    status: () => t('agentInput.commands.status'),
    stop: () => t('agentInput.commands.stop'),
    abort: () => t('agentInput.commands.abort'),
    cancel: () => t('agentInput.commands.cancel'),
};

const EMPTY_CONTRIBUTED_ACTIONS: readonly PluginContributedActionDescriptor[] = [];
const EMPTY_NATIVE_COMMANDS: readonly Pick<CommandItem, 'command' | 'description'>[] = [];

type CatalogCacheEntry = Readonly<{
    sessionId: string | null;
    session: unknown;
    metadata: unknown;
    settings: unknown;
    experiments: unknown;
    featureToggles: unknown;
    actionsSettingsV1: unknown;
    contributedActions: readonly PluginContributedActionDescriptor[];
    nativeCommands: readonly Pick<CommandItem, 'command' | 'description'>[];
    invocations: PromptInvocationsV1 | null | undefined;
    compaction: AgentSessionCompactionCapability | null | undefined;
    compactionAvailability: AgentSessionCompactionAvailabilityV1 | undefined;
    language: string | null;
    localeBundleRevision: number;
    commands: readonly CommandItem[];
}>;

type SearchIndexCacheEntry = Readonly<{
    baseCommands: readonly CommandItem[];
    hasSideQuestion: boolean;
    sideQuestionSessionId: string | null;
    sideQuestionServerId: string | null;
    sideQuestionAccountId: string | null;
    threshold: number;
    commands: readonly CommandItem[];
    fuse: Fuse<CommandItem> | null;
}>;

let lastCatalogCache: CatalogCacheEntry | null = null;
let lastSearchIndexCache: SearchIndexCacheEntry | null = null;

const FUSE_BASE_OPTIONS = {
    keys: [
        { name: 'command', weight: 0.6 },
        { name: 'description', weight: 0.2 },
        { name: 'searchTerms', weight: 0.2 },
    ],
    includeScore: true,
    shouldSort: true,
    minMatchCharLength: 1,
    ignoreLocation: true,
    useExtendedSearch: true,
};

function readActiveLocaleKey(): Readonly<{ language: string | null; localeBundleRevision: number }> {
    return {
        language: typeof getPreferredLanguage === 'function' ? getPreferredLanguage() : null,
        localeBundleRevision: typeof getLocaleBundleRevision === 'function' ? getLocaleBundleRevision() : -1,
    };
}

export function readAdvertisedAgentCommands(metadata: ReturnType<typeof readSessionOwnerMetadataView>) {
    const details = metadata?.slashCommandDetails;
    return Array.isArray(details) && details.length > 0
        ? details
        : (metadata?.slashCommands ?? []).map((command) => ({ command }));
}

// Get commands from session metadata.
// `sessionId` is null before a session exists (the new-session composer): action, built-in and
// default commands plus global prompt templates are still available; session-only templates and session-published
// commands are absent — which is the truth, not a degraded case.
function getCommandsFromSession(
    sessionId: string | null,
    contributedActions: readonly PluginContributedActionDescriptor[] = EMPTY_CONTRIBUTED_ACTIONS,
    nativeCommands: readonly Pick<CommandItem, 'command' | 'description'>[] = EMPTY_NATIVE_COMMANDS,
    invocations?: PromptInvocationsV1 | null,
    compaction?: AgentSessionCompactionCapability | null,
    compactionAvailability?: AgentSessionCompactionAvailabilityV1,
): readonly CommandItem[] {
    const state = storage.getState();
    const session = sessionId ? state.sessions?.[sessionId] : undefined;
    const metadata = session ? readSessionOwnerMetadataView(session) : null;
    const normalizedContributed = contributedActions.length === 0 ? EMPTY_CONTRIBUTED_ACTIONS : contributedActions;
    const normalizedNative = nativeCommands.length === 0 ? EMPTY_NATIVE_COMMANDS : nativeCommands;
    const { language, localeBundleRevision } = readActiveLocaleKey();
    const settings = state.settings;
    const experiments = settings?.experiments;
    const featureToggles = settings?.featureToggles;
    const actionsSettingsV1 = settings?.actionsSettingsV1;

    if (
        lastCatalogCache !== null
        && lastCatalogCache.sessionId === sessionId
        && lastCatalogCache.session === session
        && lastCatalogCache.metadata === metadata
        && lastCatalogCache.settings === settings
        && lastCatalogCache.experiments === experiments
        && lastCatalogCache.featureToggles === featureToggles
        && lastCatalogCache.actionsSettingsV1 === actionsSettingsV1
        && lastCatalogCache.contributedActions === normalizedContributed
        && lastCatalogCache.nativeCommands === normalizedNative
        && lastCatalogCache.invocations === invocations
        && lastCatalogCache.compaction === compaction
        && lastCatalogCache.compactionAvailability === compactionAvailability
        && lastCatalogCache.language === language
        && lastCatalogCache.localeBundleRevision === localeBundleRevision
    ) {
        return lastCatalogCache.commands;
    }

    // Sibling composers use the same owner; raw descriptor callers provide only
    // declaration evidence, refined by any opened-runtime publication.
    const effectiveCompaction = compactionAvailability ?? evaluateAgentSessionCompactionAvailability({
        agentId: resolveAgentIdFromSessionMetadata(metadata) ?? '', metadata,
        ...(compaction !== undefined ? { declaredCapability: compaction } : {}),
    });
    const seen = new Set<string>();
    const commands: CommandItem[] = [
        ...buildActionSlashCommands(state, seen),
        ...buildBuiltInPromptSlashCommands(),
        ...buildDefaultCommands(effectiveCompaction, sessionId !== null),
    ];
    for (let i = 0; i < commands.length; i += 1) {
        seen.add(commands[i]!.command);
    }

    // Add prompt template tokens (never overriding action/default commands).
    for (const invocation of buildPromptInvocationSlashCommands(invocations, session ? sessionId : null)) {
        if (seen.has(invocation.command)) continue;
        seen.add(invocation.command);
        commands.push(invocation);
    }
    for (const entry of [...readAdvertisedAgentCommands(metadata), ...normalizedNative]) {
        const command = normalizeSlashCommandName(entry.command);
        if (!command || seen.has(command)) continue;
        seen.add(command);
        commands.push({
            command,
            description: 'description' in entry && typeof entry.description === 'string' && entry.description.trim().length > 0
                ? entry.description
                : COMMAND_DESCRIPTIONS[command]?.(),
        });
    }

    const result = normalizedContributed.length === 0
        ? commands
        : [...commands, ...buildContributedActionSlashCommands(commands, normalizedContributed)];

    const postBuildLocale = readActiveLocaleKey();
    lastCatalogCache = {
        sessionId,
        session,
        metadata,
        settings,
        experiments,
        featureToggles,
        actionsSettingsV1,
        contributedActions: normalizedContributed,
        nativeCommands: normalizedNative,
        invocations,
        compaction,
        compactionAvailability,
        language: postBuildLocale.language,
        localeBundleRevision: postBuildLocale.localeBundleRevision,
        commands: result,
    };

    return result;
}

// Main export: search commands with fuzzy matching
export async function searchCommands(
    sessionId: string | null,
    query: string,
    options: SearchOptions = {}
): Promise<CommandItem[]> {
    const { limit = 10, threshold = 0.3, contributedActions = EMPTY_CONTRIBUTED_ACTIONS } = options;

    const baseCommands = getCommandsFromSession(
        sessionId,
        contributedActions,
        options.nativeCommands ?? EMPTY_NATIVE_COMMANDS,
        options.invocations,
        options.compaction,
        options.compactionAvailability,
    );

    const sideQuestionTarget = sessionId && options.accountScope ? { sessionId, scope: options.accountScope } : null;
    const hasSideQuestion = Boolean(sideQuestionTarget && readLastSessionSideQuestion(sideQuestionTarget));
    const sideQuestionSessionId = hasSideQuestion ? sideQuestionTarget!.sessionId : null;
    const sideQuestionServerId = hasSideQuestion ? sideQuestionTarget!.scope.serverId : null;
    const sideQuestionAccountId = hasSideQuestion ? sideQuestionTarget!.scope.accountId : null;

    let entry = lastSearchIndexCache;
    if (
        entry === null
        || entry.baseCommands !== baseCommands
        || entry.hasSideQuestion !== hasSideQuestion
        || entry.sideQuestionSessionId !== sideQuestionSessionId
        || entry.sideQuestionServerId !== sideQuestionServerId
        || entry.sideQuestionAccountId !== sideQuestionAccountId
        || entry.threshold !== threshold
    ) {
        const commands: readonly CommandItem[] = hasSideQuestion
            ? [
                {
                    key: 'last-side-question',
                    command: 'btw',
                    description: 'Last side question',
                    searchTerms: ['last side question'],
                    sideQuestionRecall: sideQuestionTarget!,
                },
                ...baseCommands,
            ]
            : baseCommands;
        entry = {
            baseCommands,
            hasSideQuestion,
            sideQuestionSessionId,
            sideQuestionServerId,
            sideQuestionAccountId,
            threshold,
            commands,
            fuse: null,
        };
        lastSearchIndexCache = entry;
    }

    // If query is empty, return all commands
    if (!query || query.trim().length === 0) {
        return entry.commands.slice(0, limit);
    }

    let fuse = entry.fuse;
    if (fuse === null) {
        fuse = new Fuse(entry.commands, {
            ...FUSE_BASE_OPTIONS,
            threshold,
        });
        lastSearchIndexCache = { ...entry, fuse };
    }

    const results = fuse.search(query, { limit });

    return results.map(result => result.item);
}

// Get all available commands for a session
export function getAllCommands(sessionId: string | null, options: Pick<SearchOptions, 'contributedActions' | 'invocations' | 'compaction' | 'compactionAvailability'> = {}): CommandItem[] {
    return [...getCommandsFromSession(
        sessionId,
        options.contributedActions ?? EMPTY_CONTRIBUTED_ACTIONS,
        EMPTY_NATIVE_COMMANDS,
        options.invocations,
        options.compaction,
        options.compactionAvailability,
    )];
}
