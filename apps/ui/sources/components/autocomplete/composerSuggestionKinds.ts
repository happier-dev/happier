import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import * as React from 'react';
import type { AgentSessionCompactionCapability, AgentSessionCompactionAvailabilityV1 } from '@happier-dev/protocol/plugins/agents';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';

import { DaemonPluginComposerReferenceSearchResponseSchema, type PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { MENTION_KIND_V1, buildMentionRefForKindV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { resolveSkillCatalogItemIdentityV1 } from '@happier-dev/protocol/runtime/catalog/skills';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginContributionIntrospectionPresentationV1 } from '@happier-dev/protocol/daemon/pluginContributionIntrospection';
import type { PluginLocalizedStringV2 } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { SessionResponsibilityCandidateV1 } from '@happier-dev/protocol/sessions/access/sessionResponsibilityV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { FileMentionSuggestion } from '@/components/sessions/agentInput/components/AgentInputSuggestionView';
import { Icon } from '@/components/ui/icons/Icon';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { buildDiscussionAccountMentionPayload } from '@/components/discussions/discussionComposerDocument';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { formatSessionResponsibilityAccessHint } from '@/components/sessions/responsibility/formatSessionResponsibilityAccessHint';
import { formatSessionResponsibilityName } from '@/components/sessions/responsibility/formatSessionResponsibilityName';
import { SessionAgentCatalogIdentityIcon } from '@/components/sessions/presentation/SessionAgentCatalogIdentityIcon';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import { searchFiles, type FileItem, type FileSuggestionScope } from '@/sync/domains/input/suggestionFile';
import {
    buildComposerSessionTokenSlug,
    readComposerSessionSuggestionItems,
} from '@/sync/domains/input/suggestionSession';
import { resolvePromptInvocationAutocompleteSelection } from '@/sync/domains/input/slashCommands/promptInvocationSuggestion';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { t, type TranslationKeyNoParams } from '@/text';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import type {
    PluginContributedActionDescriptor,
    PluginContributedActionOpenOutcome,
} from '@/components/plugins/actions/pluginContributedActionController';

import type { AutocompleteSuggestion } from './autocompleteTypes';
import { reopenLastSessionSideQuestion } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions';
import { getCommandSuggestions } from './commandSuggestions';
import { COMMAND_SUGGESTION_ROW_HEIGHT } from './commandSuggestionConstants';
import { listWaysOfWorking, putWayRequest } from '@/components/sessions/new/starters/composerStarters';
import type { ComposerReferenceTriggerV1 } from '@happier-dev/protocol/plugins/contributions/composer-reference-providers';
import {
    matchesComposerSuggestionQuery,
    resolveComposerSuggestionSkillIdentity,
    type ComposerSuggestionCatalogs,
    type ComposerSuggestionSkillItem,
} from './composerSuggestionCatalogs';
import {
    COMPOSER_SUGGESTION_KIND_IDS,
    resolveComposerSuggestionKindIdsForTrigger,
    resolveComposerSuggestionTriggersForKind,
    type ComposerSuggestionKindId,
    type ComposerSuggestionTrigger,
} from './composerSuggestionGrammar';
import { COMPOSER_SUGGESTION_KIND_DEADLINE_MS } from './composerSuggestionDeadlines';
import { resolveDiscussionSuggestions } from './discussionSuggestions';
import { buildSkillComposerGroups, pickSkillComposerRow, type SkillComposerSource } from '@/sync/domains/skills/skillComposerGroups';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ExpressionAttachmentHandler } from '@/components/expressions/ExpressionComposerControl';
import { resolveExpressionShortcodeSuggestions } from '@/components/expressions/expressionShortcodeSuggestions';
import { buildExpressionAttachment, resolveExpressionAttachmentDelivery, type ExpressionAttachmentDelivery } from '@/components/expressions/expressionChoice';
import { EXPRESSION_SHORTCODE_RESULT_LIMIT, readExpressionShortcodeSuggestions } from '@/components/expressions/readExpressionShortcodeSuggestions';
import { buildComposerFileReferenceSelection, buildComposerSessionReferenceSelection, buildContributedComposerReferenceSelection,
    buildComposerSkillReferenceSelection, buildComposerVendorPluginReferenceSelection } from '@/sync/domains/input/composerReferenceSelection';

/**
 * Composer suggestion registry — one owner for each kind's candidate resolution,
 * row content, token formatting and selection application (R-3).
 *
 * It spans `@` references, `$` skills and `/` commands, which is why it is a
 * *suggestion* registry and not a mention registry (D-1): a slash command is not
 * a mention. Reference-producing kinds will later gain `toMentionRef`; command
 * kinds implement `applySelection`, because a prompt invocation rewrites the
 * whole composer input and cannot be expressed as a token string (D-20).
 *
 * The trigger a kind uses is declared in `composerSuggestionGrammar.ts` and is
 * never restated here.
 *
 * **Every dependency here is imported statically, deliberately.** A first-party
 * `await import(...)` is not a local registry lookup on native: Expo's dev server
 * enables lazy bundling, so it becomes an HTTP fetch of that module's remaining
 * subgraph at call time (`utils/platform/loadExpoNotifications.ts` documents the
 * same mechanism). Measured on an iOS dev client, the chunk behind `suggestionFile`
 * is 68 MB and the request never completed: the `file` kind never settled, so
 * typing `@` showed nothing, and `applySelection`'s load never settled either, so
 * tapping a prompt-template row did nothing. `/` kept working only because its
 * resolver was already a static import. Deferring a module load here buys a
 * deferred initialization inside one bundle and costs the whole feature on the
 * platform users run; pinned by `composerSuggestionKinds.moduleLoad.native.test.ts`.
 */

export type { ComposerSuggestionKindId } from './composerSuggestionGrammar';

/**
 * The mounted Session composer is the only host that offers all first-party
 * suggestion kinds. Keep its eligibility list beside the registry so the host
 * and its real picker wiring test cannot drift into separate decisions.
 */
export const SESSION_COMPOSER_SUGGESTION_KINDS = [
    'file',
    'vendorPlugin',
    'session',
    'discussion',
    'composerReference',
    'skill',
    'slashCommand',
    'expression',
] as const satisfies readonly ComposerSuggestionKindId[];

/**
 * The NEW-session composer's eligibility list (R-9): exactly the kinds whose candidate source
 * exists before a session does. Files are workspace state — the user has already picked the
 * machine and the folder — referenceable sessions and discussions are the target server's, not this session's,
 * and composer references come from the target daemon's current projection. Native skills and
 * commands use the launch-scoped preflight catalog; vendor plugins remain session metadata.
 *
 * It lives beside the session list for the same reason that one does: kept private to the
 * screen model, the host's decision and the wiring test's could drift, and dropping a kind
 * here silently removes a user-visible capability with no failing test anywhere.
 */
export const NEW_SESSION_COMPOSER_SUGGESTION_KINDS = [
    'file',
    'session',
    'discussion',
    'composerReference',
    'skill',
    'slashCommand',
    'wayOfWorking',
    'expression',
] as const satisfies readonly ComposerSuggestionKindId[];

/**
 * A Discussion offers its roster beside ordinary people and executable Session candidates.
 * The host supplies both sources; ordinary Agent reference catalogs stay separate.
 */
export const DISCUSSION_COMPOSER_SUGGESTION_KINDS = [
    'accountMention',
    'session',
    'composerReference',
    'expression',
] as const satisfies readonly ComposerSuggestionKindId[];

/**
 * The discussion adapter's Account search: the only candidate source of the `accountMention` kind.
 * The host supplies it because who may be mentioned is the discussion's decision (its Session, its
 * Home and its availability), not the registry's. `hasMore` says the page is not every match;
 * `retry` makes the open picker search again (the host changes its suggestion handler).
 */
export type ComposerAccountMentionSource = Readonly<{
    search(params: Readonly<{
        query: string;
        limit: number;
        signal?: AbortSignal;
    }>): Promise<Readonly<{ candidates: readonly SessionResponsibilityCandidateV1[]; hasMore: boolean }>>;
    retry(): void;
}>;

/** Which session catalog snapshot a kind reads, if any. */
export type ComposerSuggestionCatalogKey = 'vendorPlugins' | 'skills' | 'commands';

/**
 * Placement-owned daemon facts for the public reference search. The picker gets
 * no resolver callback or retained catalog: it reads the raw projection only to
 * discover the generation-bound identities that the daemon already admitted.
 */
export type ComposerReferenceSearchHost = Readonly<{
    machineId: string;
    serverId?: string | null;
    projection: PluginProjectionV2;
    pluginUiProjection: PluginUiProjectionModel;
    /** Account compositions may select a different producer for each plugin. */
    contributorPluginId?: string;
    /** False as soon as this composer loses focus, scope, or projection currency. */
    isCurrent(): boolean;
}>;

export type ComposerSuggestionResolveContext = Readonly<{
    /**
     * The session whose *published* state this composer reads: its command list, its plugin
     * and skill catalogs, and which session the `@session` picker must exclude.
     *
     * `null` before the session exists. That is not a degraded case — it is the honest
     * answer, and the kinds that need a session simply contribute nothing. It replaces a
     * `'__new_session__'` sentinel that was threaded through session-addressed APIs to fake
     * one, and which made every session-addressed lookup silently answer for no session.
     */
    sessionId: string | null;
    /**
     * The machine and folder this composer's file search is addressed to.
     *
     * Files are not session state, they are workspace state, so this is what scopes them —
     * for an existing session (which resolves its own workspace target) and for the
     * new-session composer (which has the machine and directory the user just picked) alike.
     * There is no host-specific branch: a host with no folder yet passes `null`.
     */
    workspace: FileSuggestionScope | null;
    /**
     * The server this composer targets, when the host has no session to derive it from.
     *
     * Only the new-session composer sets it: it declares the server its session will spawn
     * on. Every other host leaves it `null` and the current session's server is used. It is
     * not a duplicate of `workspace.serverId`: this one answers "whose sessions are
     * referenceable" (D-8), that one is part of a machine address.
     */
    serverId: string | null;
    /** The Account this composer sends to, for its installed expression packs. Omitted: the focused Account. */
    accountLifetime?: ServerAccountScopeLifetime | null;
    expressionAttachments?: boolean;
    /** Token query with the trigger stripped and any quoted span unquoted. */
    trigger: ComposerSuggestionTrigger;
    query: string;
    /** `query` with a matched scope alias removed (`@plugin:foo` -> `foo`). */
    scopedQuery: string;
    /** The scope alias matched in the token, or null. */
    scope: string | null;
    catalogs: ComposerSuggestionCatalogs;
    /** Current catalog read, started only by the kind that consumes it. */
    loadCatalogs?: () => Promise<ComposerSuggestionCatalogs>;
    limit: number;
    /** The active query's cancellation, owned by `useActiveSuggestions`. */
    signal?: AbortSignal;
    /** Absent outside the mounted, current session composer. */
    composerReferenceHost?: ComposerReferenceSearchHost | null;
    /** Current controller-admitted session Actions for the slash kind only. */
    contributedActions?: readonly PluginContributedActionDescriptor[];
    compaction?: AgentSessionCompactionCapability | null;
    compactionAvailability?: AgentSessionCompactionAvailabilityV1;
    /** Incremental rows from a provider family, still fenced by its host currentness. */
    publish?: (suggestions: readonly AutocompleteSuggestion[]) => void;
    /** Absent outside a human discussion's composer. */
    accountMentions?: ComposerAccountMentionSource | null;
    /** The host's library/Found source for the `$` groups; absent where no Agent is known yet. */
    skillSource?: SkillComposerSource | null;
}>;

export type ComposerSuggestionSelectionResult =
    | Readonly<{ handled: false; preserveInput?: boolean }>
    | Readonly<{ handled: true; text: string; cursorPosition: number }>;

export type ComposerSuggestionApplySelectionArgs = Readonly<{
    suggestion: AutocompleteSuggestion;
    inputText: string;
    selection: Readonly<{ start: number; end: number }>;
    activeWord: Readonly<{ offset: number; endOffset: number }> | null;
    /** Mounted host callback that opens the controller-owned Action/form path. */
    onContributedActionSuggestionSelect?: (
        action: PluginContributedActionDescriptor,
    ) => Promise<PluginContributedActionOpenOutcome> | PluginContributedActionOpenOutcome;
    /** Mounted host callback that attaches an immutable pack expression chosen from `:shortcode:`. */
    onExpressionAttachment?: ExpressionAttachmentHandler | null;
    expressionMediaDelivery?: ExpressionAttachmentDelivery;
}>;

export type ComposerSuggestionKindDefinition = Readonly<{
    id: ComposerSuggestionKindId;
    /**
     * Token scope aliases that select this kind exclusively. `plugin` and
     * `plugins` are an alias pair, not two kinds.
     */
    scopes?: readonly string[];
    catalog?: ComposerSuggestionCatalogKey;
    /** Maximum rows this kind contributes. Per-trigger sums are bounded (D-22). */
    limit: number;
    /** A non-RPC source owns cold completion instead of borrowing the daemon RPC ceiling. */
    coldStartWait?: 'producer';
    /**
     * Picker section header for this kind's rows (R-1). Resolved at render time
     * so a language change is picked up, exactly like `markdown.slash.groups.*`.
     */
    sectionTitleKey: TranslationKeyNoParams;
    /**
     * Leading glyph for the default `CommandMenuRow`. Kinds that render their own
     * row through `component` do not set it.
     */
    icon?: () => React.ReactNode;
    resolve: (context: ComposerSuggestionResolveContext) => Promise<readonly AutocompleteSuggestion[]>;
    /**
     * Rewrites the composer input when a candidate is chosen, for kinds whose
     * selection is not "replace the token with a string".
     */
    applySelection?: (args: ComposerSuggestionApplySelectionArgs) => Promise<ComposerSuggestionSelectionResult>;
}>;

function buildFileSuggestion(file: FileItem): AutocompleteSuggestion {
    const selection = buildComposerFileReferenceSelection(file.fullPath, file.fileName);
    return {
        kind: 'file',
        key: `file-${file.fullPath}`,
        text: selection.token,
        structuredInput: selection.payload,
        component: () => React.createElement(FileMentionSuggestion, {
            fileName: file.fileName,
            filePath: file.filePath,
            fileType: file.fileType,
        }),
    };
}

async function resolveFileSuggestions(
    context: ComposerSuggestionResolveContext,
): Promise<readonly AutocompleteSuggestion[]> {
    if (context.catalogs.files) return context.catalogs.files.map(buildFileSuggestion);
    // Failures propagate. A `catch { return [] }` here used to make a failed import,
    // a rejected file-search RPC and a genuinely empty result the SAME observable
    // outcome — an empty picker with no diagnostic anywhere. The dispatcher already
    // turns a rejected kind into "no rows plus one diagnostic" (D-25), which is the
    // single place that decision belongs.
    // Addressed by the composer's machine + folder, never by its session: `workspace` is
    // `null` only when this host genuinely has no folder yet, and then there is nothing to
    // search rather than a session-shaped lookup that silently answers for the wrong scope.
    const page = await searchFiles(context.workspace, context.scopedQuery, {
        limit: context.limit,
        ...(context.signal ? { signal: context.signal } : {}),
    });
    if (!page.corpusTruncated) return page.items.map(buildFileSuggestion);
    return [
        ...page.items.slice(0, context.limit - 1).map(buildFileSuggestion),
        { kind: 'file', key: 'status:incomplete', text: '', label: t('externalSessions.browseContentStopped'), disabled: true },
    ];
}

function matchesNormalizedNeedle(value: string, needle: string): boolean {
    return needle.length === 0 || value.toLowerCase().includes(needle);
}

async function resolveVendorPluginSuggestions(
    context: ComposerSuggestionResolveContext,
): Promise<readonly AutocompleteSuggestion[]> {
    const seen = new Set<string>();
    const out: AutocompleteSuggestion[] = [];
    const needle = context.scopedQuery.trim().toLowerCase();
    const catalogs = context.loadCatalogs ? await context.loadCatalogs() : context.catalogs;
    for (const plugin of catalogs.vendorPlugins ?? []) {
        if (out.length >= context.limit) break;
        // The daemon's own `mentionable` decision wins when present; the
        // installed+enabled pair is the fallback for older snapshots.
        const mentionable = plugin.mentionable ?? (plugin.installed === true && plugin.enabled === true);
        if (!mentionable) continue;
        if (seen.has(plugin.vendorPluginRef)) continue;
        const label = plugin.displayName ?? plugin.name;
        if (
            needle.length > 0
            && !matchesNormalizedNeedle(plugin.name, needle)
            && !matchesNormalizedNeedle(label, needle)
        ) continue;
        seen.add(plugin.vendorPluginRef);
        const selection = buildComposerVendorPluginReferenceSelection({ kind: 'vendorPlugin',
            vendorPluginRef: plugin.vendorPluginRef, label,
            ...(plugin.backendId ? { backendId: plugin.backendId } : {}),
            ...(plugin.agentId ? { agentId: plugin.agentId } : {}),
        });
        out.push({
            kind: 'vendorPlugin',
            key: `vendor-plugin-${plugin.vendorPluginRef}`,
            text: selection.token,
            label: selection.label,
            // Same precedence the deleted bespoke row used, so consolidation is
            // not a silent copy change.
            description: plugin.marketplace ?? plugin.source ?? plugin.name,
            structuredInput: selection.payload,
        });
    }
    return out;
}

/** The scope alias that narrows `@` to same-server Sessions. */
const SESSION_SUGGESTION_SCOPE = 'session';

/**
 * A Session row carries a relative `session:<id>` reference. The display slug is
 * intentionally advisory: title renames change the next token a user sees but
 * never the durable identity or server scope.
 */
async function resolveSessionSuggestions(
    context: ComposerSuggestionResolveContext,
): Promise<readonly AutocompleteSuggestion[]> {
    const out: AutocompleteSuggestion[] = [];
    const needle = context.scopedQuery.trim().toLowerCase();
    const matchesSessionItem = (item: Readonly<{ id: string; title: string; workspaceLabel?: string | null }>): boolean => {
        if (needle.length === 0) return true;
        if (matchesNormalizedNeedle(item.title, needle)) return true;
        if (item.workspaceLabel && matchesNormalizedNeedle(item.workspaceLabel, needle)) return true;
        return matchesNormalizedNeedle(buildComposerSessionTokenSlug(item), needle);
    };
    const sessions = context.catalogs.sessions ?? readComposerSessionSuggestionItems(
        {
            serverId: context.serverId,
            currentSessionId: context.sessionId,
        },
        readSessionRecordingVisibility(),
        {
            limit: context.limit,
            matches: matchesSessionItem,
        },
    );
    const now = Date.now();
    for (let i = 0; i < sessions.length; i += 1) {
        if (out.length >= context.limit) break;
        const item = sessions[i]!;
        if (context.catalogs.sessions !== undefined && !matchesSessionItem(item)) {
            continue;
        }
        const selection = buildComposerSessionReferenceSelection(item);
        const ageText = item.lastActivityAt == null ? null : formatRelativeTimeShort(item.lastActivityAt, now);
        const contextText = item.workspaceLabel ?? item.agentLabel ?? t('composerReferences.kindSession');
        out.push({
            kind: 'session',
            key: `session-${item.id}`,
            text: selection.token,
            label: item.title,
            // Age distinguishes Sessions sharing a workspace; context stays secondary to their title.
            description: ageText ? `${ageText} · ${contextText}` : contextText,
            // Which agent is running in a session is what a user scans this list for, so the
            // row carries that session's machine-qualified catalog mark rather than the kind's
            // shared glyph. The projection carries the exact declared identity (external plugin
            // Agents included) plus the machine/server scope the mark resolves against; the
            // canonical icon stays neutral when the catalog cannot resolve it. A session that
            // declares no Agent at all keeps the glyph: a wrong mark is worse than a generic one.
            ...(item.agentId
                ? {
                    icon: React.createElement(SessionAgentCatalogIdentityIcon, {
                        agentId: item.agentId,
                        machineId: item.machineId,
                        serverId: item.serverId,
                        size: 16,
                        testID: `composer-session-agent-logo-${item.id}`,
                    }),
                }
                : {}),
            structuredInput: selection.payload,
        });
    }
    return out;
}

function isComposerReferenceHostCurrent(host: ComposerReferenceSearchHost): boolean {
    try {
        return host.isCurrent();
    } catch {
        return false;
    }
}

/**
 * The raw projection is the sole reference-discovery input. It has lifecycle
 * evidence for every contribution, unlike the normalized Action catalog; using
 * that catalog here would create a second reference registry with different
 * currentness rules.
 */
type CurrentComposerReference = Readonly<{
    reference: PluginContributionIdentityV1;
    occurrenceId: string;
    presentation: PluginContributionIntrospectionPresentationV1;
}>;

export function listCurrentComposerReferences(
    projection: PluginProjectionV2,
): readonly CurrentComposerReference[] {
    const seen = new Set<string>();
    const references: CurrentComposerReference[] = [];
    for (const record of projection.contributionIntrospection?.contributions ?? []) {
        const presentation = record.presentation;
        if (
            record.contribution.kind !== 'localId'
            || record.contribution.family !== 'composerReferences'
            || record.registration.state !== 'bound'
            || record.activation.state !== 'active'
            || !record.occurrenceId
            || record.registration.occurrenceId !== record.occurrenceId
            || record.activation.occurrenceId !== record.occurrenceId
            || !presentation
            || presentation.kind !== 'composerReference'
        ) {
            continue;
        }
        const reference = {
            pluginId: record.contribution.pluginId,
            localId: record.contribution.localId,
        };
        const identity = `${reference.pluginId}\u0000${reference.localId}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        references.push({ reference, occurrenceId: record.occurrenceId, presentation });
    }
    return references;
}

function sameComposerReference(
    left: PluginContributionIdentityV1,
    right: PluginContributionIdentityV1,
): boolean {
    return left.pluginId === right.pluginId && left.localId === right.localId;
}

function composerReferenceDescription(params: Readonly<{
    reference: PluginContributionIdentityV1;
    providerDescription: string | undefined;
    candidateDescription: string | undefined;
}>): string {
    const qualifiedReference = `${params.reference.pluginId}/${params.reference.localId}`;
    return [
        params.providerDescription,
        params.candidateDescription,
        qualifiedReference,
    ].filter((part): part is string => typeof part === 'string' && part.length > 0).join(' · ');
}

function readPluginLocalizedText(value: PluginLocalizedStringV2): string {
    return typeof value === 'string' ? value : value.fallback;
}

function collectComposerReferenceRows(
    rowsByReference: readonly (readonly AutocompleteSuggestion[] | null)[],
    limit: number,
): AutocompleteSuggestion[] {
    const rows: AutocompleteSuggestion[] = [];
    for (const contributionRows of rowsByReference) {
        if (!contributionRows) continue;
        for (const row of contributionRows) {
            if (rows.length >= limit) return rows;
            rows.push(row);
        }
    }
    return rows;
}

function buildComposerReferenceRows(params: Readonly<{
    contribution: CurrentComposerReference;
    page: readonly Readonly<{ id: string; label: string; description?: string }>[];
    trigger: ComposerReferenceTriggerV1;
    limit: number;
}>): readonly AutocompleteSuggestion[] {
    const { contribution } = params;
    const providerDescription = contribution.presentation.description === undefined
        ? undefined
        : readPluginLocalizedText(contribution.presentation.description);
    const rows: AutocompleteSuggestion[] = [];
    for (const candidate of params.page) {
        if (rows.length >= params.limit) break;
        const selection = buildContributedComposerReferenceSelection({ reference: contribution.reference, candidate, trigger: params.trigger });
        if (!selection) continue;
        rows.push({
            kind: 'composerReference',
            key: `composer-reference-${JSON.stringify([
                contribution.reference.pluginId,
                contribution.reference.localId,
                candidate.id,
            ])}`,
            text: selection.token,
            label: candidate.label,
            group: readPluginLocalizedText(contribution.presentation.title),
            icon: React.createElement(Icon, {
                name: resolvePluginUiIconName(contribution.presentation.icon),
                size: 16,
            }),
            description: composerReferenceDescription({
                reference: contribution.reference,
                providerDescription,
                candidateDescription: candidate.description,
            }),
            structuredInput: selection.payload,
        });
    }
    return rows;
}

/**
 * Resolves candidates through the single daemon reference search RPC. Selection
 * stores only Protocol's qualified reference/candidate identity; it deliberately
 * does not resolve context in the UI, where a picker result could outlive the
 * daemon generation that produced it.
 */
async function resolveComposerReferenceSuggestions(
    context: ComposerSuggestionResolveContext,
): Promise<readonly AutocompleteSuggestion[]> {
    const host = context.composerReferenceHost;
    const machineId = host?.machineId.trim();
    const trigger = context.trigger;
    if (
        trigger === ':'
        || !host
        || !machineId
        || context.signal?.aborted
        || !isComposerReferenceHostCurrent(host)
    ) {
        return [];
    }

    const references = listCurrentComposerReferences(host.projection).filter((contribution) => (
        contribution.presentation.triggers.includes(trigger)
        && (!host.contributorPluginId || contribution.reference.pluginId === host.contributorPluginId)
    ));
    if (references.length === 0) return [];

    const rowsByReference: Array<readonly AutocompleteSuggestion[] | null> = references.map(() => null);
    const providerAbort = new AbortController();
    const onContextAbort = () => providerAbort.abort();
    context.signal?.addEventListener('abort', onContextAbort, { once: true });
    const publishCurrentRows = () => {
        if (context.signal?.aborted || !isComposerReferenceHostCurrent(host)) return;
        context.publish?.(collectComposerReferenceRows(rowsByReference, context.limit));
    };
    const providerWork = references.map(async (contribution, index) => {
        const { reference } = contribution;
        if (context.signal?.aborted || !isComposerReferenceHostCurrent(host)) return null;
        const raw = await machineRpcWithServerScope<unknown, Readonly<{
            machineId: string;
            expectedOccurrenceId: string;
            reference: PluginContributionIdentityV1;
            trigger: ComposerReferenceTriggerV1;
            query: string;
        }>>({
            machineId,
            ...(host.serverId ? { serverId: host.serverId } : {}),
            method: RPC_METHODS.DAEMON_PLUGIN_COMPOSER_REFERENCE_SEARCH,
            payload: {
                machineId,
                expectedOccurrenceId: contribution.occurrenceId,
                reference,
                trigger,
                query: context.scopedQuery,
            },
            signal: providerAbort.signal,
        });
        if (context.signal?.aborted || !isComposerReferenceHostCurrent(host)) return null;

        const response = DaemonPluginComposerReferenceSearchResponseSchema.safeParse(raw);
        if (
            !response.success
            || !response.data.ok
            || !sameComposerReference(response.data.reference, reference)
        ) {
            return null;
        }
        const rows = buildComposerReferenceRows({
            contribution,
            page: response.data.page,
            trigger,
            limit: context.limit,
        });
        if (context.signal?.aborted || !isComposerReferenceHostCurrent(host)) return null;
        rowsByReference[index] = rows;
        publishCurrentRows();
        return rows;
    });
    const allProviders = Promise.allSettled(providerWork);
    let deadlineElapsed = false;
    const results = await Promise.race([
        allProviders.then((value) => ({ kind: 'all' as const, value })),
        new Promise<{ kind: 'partial'; value: readonly AutocompleteSuggestion[] }>((resolve) => {
            const timer = setTimeout(() => {
                deadlineElapsed = true;
                const rows = collectComposerReferenceRows(rowsByReference, context.limit);
                if (rows.length > 0) {
                    providerAbort.abort();
                    resolve({ kind: 'partial', value: rows });
                }
            }, COMPOSER_SUGGESTION_KIND_DEADLINE_MS);
            allProviders.then(() => clearTimeout(timer), () => clearTimeout(timer));
            providerWork.forEach((work) => {
                void work.then(() => {
                    if (!deadlineElapsed) return;
                    const rows = collectComposerReferenceRows(rowsByReference, context.limit);
                    if (rows.length > 0) {
                        providerAbort.abort();
                        resolve({ kind: 'partial', value: rows });
                    }
                }, () => {});
            });
        }),
    ]);
    context.signal?.removeEventListener('abort', onContextAbort);
    if (results.kind === 'partial') return results.value;
    const settledResults = results.value;
    if (context.signal?.aborted || !isComposerReferenceHostCurrent(host)) return [];

    let firstFailure: unknown;
    for (const result of settledResults) {
        if (result.status === 'rejected') {
            firstFailure ??= result.reason;
        }
    }
    const out = collectComposerReferenceRows(rowsByReference, context.limit);
    // A successful reference contribution still renders when another failed. If every
    // contribution rejected, retain the dispatcher's existing diagnostic contract
    // rather than making transport and "no candidates" indistinguishable.
    if (out.length === 0 && firstFailure !== undefined) throw firstFailure;
    return out;
}

/** The catalog origin fold the composer catalog reader applies, for snapshots a host supplies directly. */
function withSkillCatalogOrigin(skill: ComposerSuggestionSkillItem): ComposerSuggestionSkillItem {
    return skill.origin ? skill : { ...skill, origin: skill.source ?? skill.projectionKind };
}

/**
 * The `$` kind (P6 U6.8): the Session's own skills, then the Account's library, then what the Machine's
 * Agent keeps natively. Grouping, identity dedupe, user-invocable filtering and search are
 * `buildSkillComposerGroups`; a library pick turns the skill on through `pickSkillComposerRow`. The
 * Session's own rows keep the full catalog payload the send path reads.
 */
async function resolveSkillSuggestions(
    context: ComposerSuggestionResolveContext,
): Promise<readonly AutocompleteSuggestion[]> {
    const source = context.skillSource ?? null;
    let catalogs = context.catalogs;
    let facts = source?.peek() ?? null;
    const rows = () => {
        const raw = catalogs.skills ?? [];
        const catalog = raw.map(withSkillCatalogOrigin);
        // The first catalog entry per Protocol identity is the one the groups keep; its row keeps the
        // entry exactly as the catalog published it.
        const catalogByIdentity = new Map<string, ComposerSuggestionSkillItem>();
        catalog.forEach((item, index) => {
            const id = resolveSkillCatalogItemIdentityV1(item)?.id;
            if (id && !catalogByIdentity.has(id)) catalogByIdentity.set(id, raw[index]!);
        });
        const groups = buildSkillComposerGroups({
            open: true, query: context.scopedQuery, agentId: source?.agentId ?? '', sessionItems: catalog,
            machineId: source?.machineId ?? null, libraryItems: facts?.libraryItems ?? [], found: facts?.found ?? null,
        });
        // Catalog entries that differ only in display case share one picker row (the row identity owner).
        const keys = new Set<string>();
        // Each group keeps a fair share of the kind's rows, so a long session catalog never hides the library.
        const perGroup = Math.max(4, Math.floor(context.limit / Math.max(1, groups.length)));
        return groups.flatMap((group) => group.rows.slice(0, perGroup).map((row): AutocompleteSuggestion | null => {
            const title = group.kind === 'session' ? t('capabilities.session.picker.inThisSession')
                : group.kind === 'library' ? t('capabilities.session.picker.yourLibrary')
                    : t('capabilities.session.picker.foundOn', { machine: source?.machineName ?? group.machineId ?? '' });
            const base = { kind: 'skill' as const, group: title };
            if (group.kind === 'session') {
                const skill = catalogByIdentity.get(row.key)!;
                const catalogOrigin = withSkillCatalogOrigin(skill).origin;
                const selection = buildComposerSkillReferenceSelection({
                        kind: 'skill',
                        ...(skill.id ? { id: skill.id } : {}),
                        name: skill.name,
                        ...(skill.path ? { path: skill.path } : {}),
                        ...(skill.displayName ? { displayName: skill.displayName } : {}),
                        ...(skill.description ? { description: skill.description } : {}),
                        ...(catalogOrigin ? { origin: catalogOrigin } : {}),
                        ...(skill.projectionKind ? { projectionKind: skill.projectionKind } : {}),
                        ...(skill.projectionRef ?? skill.projectionKind ? { projectionRef: skill.projectionRef ?? skill.projectionKind } : {}),
                        ...(skill.backendId ? { backendId: skill.backendId } : {}),
                        ...(skill.agentId ? { agentId: skill.agentId } : {}),
                });
                if (!selection) return null;
                return {
                    ...base,
                    text: selection.token,
                    key: `skill-${resolveComposerSuggestionSkillIdentity(skill).suggestionKey}`,
                    label: selection.label,
                    description: skill.description ?? skill.origin ?? skill.source ?? skill.projectionRef ?? skill.projectionKind ?? skill.name,
                    structuredInput: selection.payload,
                };
            }
            // A library skill cannot join a running Session whose Agent can neither reload skills live nor
            // resume (P8 F4): the row stays listed with the Session apply words and cannot be picked.
            const newSessionsOnly = row.source === 'library' && source?.applyTiming()?.t === 'new_sessions_only';
            const selection = buildComposerSkillReferenceSelection({ kind: 'skill',
                ...(row.skillId ? { id: row.skillId } : {}), name: row.name, origin: row.identity.origin,
                ...(row.identity.backendId ? { backendId: row.identity.backendId } : {}),
            });
            if (!selection) return null;
            return {
                ...base,
                text: selection.token,
                key: `skill-${group.kind}:${row.key}`,
                label: row.name,
                ...(newSessionsOnly
                    ? { description: t('capabilities.session.apply.newSessionsOnly', { item: '', machine: '' }), disabled: true as const }
                    : row.description ? { description: row.description } : {}),
                structuredInput: selection.payload,
                ...(source && row.source === 'library' && !newSessionsOnly ? { selectionEffect: () => pickSkillComposerRow(row, source.owner) } : {}),
            };
        })).filter((suggestion): suggestion is AutocompleteSuggestion => suggestion !== null)
            .filter((suggestion) => !keys.has(suggestion.key) && Boolean(keys.add(suggestion.key))).slice(0, context.limit);
    };
    const first = rows();
    // Each completion can carry the same facts (catalog reads normalize into fresh
    // objects). Keep this query's projection until those facts actually change,
    // including the apply timing read by library rows.
    let lastSkillsRef = catalogs.skills;
    let lastFactsRef = facts;
    let lastTimingRef = source?.applyTiming() ?? null;
    const inputsKey = () => stableJsonStringify([catalogs.skills ?? [], facts, lastTimingRef]);
    let projectedInputs: string | null = null;
    let currentRows = first;
    const publish = () => {
        if (context.signal?.aborted) return;
        const nextTiming = source?.applyTiming() ?? null;
        if (catalogs.skills === lastSkillsRef && facts === lastFactsRef && nextTiming === lastTimingRef) {
            return;
        }
        if (projectedInputs === null) {
            projectedInputs = stableJsonStringify([lastSkillsRef ?? [], lastFactsRef, lastTimingRef]);
        }
        lastSkillsRef = catalogs.skills;
        lastFactsRef = facts;
        lastTimingRef = nextTiming;
        const inputs = inputsKey();
        if (inputs === projectedInputs) return;
        projectedInputs = inputs;
        currentRows = rows();
        context.publish?.(currentRows);
    };
    if (source && !context.signal?.aborted) context.publish?.(first);
    await Promise.all([
        context.loadCatalogs?.().then(current => { catalogs = current; publish(); }),
        source?.read().then(current => { facts = current; publish(); }),
    ]);
    publish();
    return context.signal?.aborted ? first : currentRows;
}

/** Run the producing owner's write before inserting its token, preserving input on refusal. */
async function applySelectionEffect(
    args: ComposerSuggestionApplySelectionArgs,
): Promise<ComposerSuggestionSelectionResult> {
    const effect = args.suggestion.selectionEffect;
    if (!effect) return { handled: false };
    const result = await effect();
    if (result.ok) return { handled: false };
    publishPresentationNotice({
        key: 'composer-skill-pick',
        message: t('capabilities.control.changeFailed'),
        severity: 'error',
    });
    return { handled: false, preserveInput: true };
}

async function resolveSlashCommandSuggestions(
    context: ComposerSuggestionResolveContext,
): Promise<readonly AutocompleteSuggestion[]> {
    const catalogs = context.loadCatalogs ? await context.loadCatalogs() : context.catalogs;
    return await getCommandSuggestions(context.sessionId, context.scopedQuery, {
        serverId: context.serverId,
        accountLifetime: context.accountLifetime,
        limit: context.limit,
        contributedActions: context.contributedActions,
        compaction: context.compaction,
        compactionAvailability: context.compactionAvailability,
        ...(catalogs.commands ? { nativeCommands: catalogs.commands } : {}),
    });
}

/** A new Session's ways of working under its commands: a word of the title finds one, so `/r…` still starts with its commands. */
async function resolveWayOfWorkingSuggestions(
    context: ComposerSuggestionResolveContext,
): Promise<readonly AutocompleteSuggestion[]> {
    const needle = context.scopedQuery.trim().toLocaleLowerCase();
    return listWaysOfWorking()
        .filter((way) => ` ${way.title.toLocaleLowerCase()}`.includes(needle ? ` ${needle}` : ''))
        .map((way) => ({
            kind: 'wayOfWorking' as const,
            key: way.id,
            text: way.request,
            label: way.title,
            description: way.summary,
            icon: React.createElement(Icon, { name: way.icon, size: 16 }),
            rowHeight: COMMAND_SUGGESTION_ROW_HEIGHT,
        }));
}

/** The typed `/…` makes room for the way's request; everything else in the message stays. */
async function applyWayOfWorkingSelection(
    args: ComposerSuggestionApplySelectionArgs,
): Promise<ComposerSuggestionSelectionResult> {
    const start = args.activeWord?.offset ?? args.selection.start;
    const end = args.activeWord?.endOffset ?? args.selection.end;
    const text = putWayRequest(args.inputText.slice(0, start) + args.inputText.slice(end), args.suggestion.text);
    return { handled: true, text, cursorPosition: text.length };
}

/**
 * A prompt-template slash command replaces the ENTIRE composer input with the
 * expanded template, so it cannot be expressed as a token string (D-20). This
 * used to be duplicated byte-for-byte in `SessionView` and
 * `useNewSessionScreenModel`; the kind owns it now.
 */
async function applySlashCommandSelection(
    args: ComposerSuggestionApplySelectionArgs,
): Promise<ComposerSuggestionSelectionResult> {
    const sideQuestionRecall = args.suggestion.sideQuestionRecall;
    if (sideQuestionRecall) {
        if (!reopenLastSessionSideQuestion(sideQuestionRecall)) return { handled: false, preserveInput: true };
        const start = args.activeWord?.offset ?? args.selection.start;
        const end = args.activeWord?.endOffset ?? args.selection.end;
        return { handled: true, text: args.inputText.slice(0, start) + args.inputText.slice(end), cursorPosition: start };
    }
    const action = args.suggestion.pluginContributedAction;
    if (action) {
        if (!args.onContributedActionSuggestionSelect) return { handled: false };
        const outcome = await args.onContributedActionSuggestionSelect(action);
        if (outcome.kind === 'stale' || outcome.kind === 'unavailable') {
            // The host has already presented generic feedback for these typed
            // outcomes. Keep the user's original slash token so it can be
            // retried after the current catalog is restored.
            return { handled: false, preserveInput: true };
        }
        const start = args.activeWord?.offset ?? args.selection.start;
        const end = args.activeWord?.endOffset ?? args.selection.end;
        return {
            handled: true,
            text: args.inputText.slice(0, start) + args.inputText.slice(end),
            cursorPosition: start,
        };
    }
    if (!args.suggestion.promptInvocation) return { handled: false };
    const result = await resolvePromptInvocationAutocompleteSelection({
        input: args.inputText,
        selection: args.selection,
        activeWord: args.activeWord ?? undefined,
        suggestion: args.suggestion,
    });
    return result.handled && typeof result.text === 'string' && typeof result.cursorPosition === 'number'
        ? { handled: true, text: result.text, cursorPosition: result.cursorPosition }
        : { handled: false };
}

/**
 * People who can read the Session, from the discussion adapter's search. The row carries the
 * Account as its identity, bound to the name exactly as the author sees it (`@Alice Ng`); the
 * composer's range-bound mention holds that identity, so the token is never quoted or re-parsed.
 * The kind keeps its two list states: more matches than fit end in "Type more to narrow" (the
 * per-kind budget, D-22, leaves no room for paging), and a failed search is a Retry row.
 */
async function resolveAccountMentionSuggestions(
    context: ComposerSuggestionResolveContext,
): Promise<readonly AutocompleteSuggestion[]> {
    const source = context.accountMentions;
    if (!source) return [];
    const candidateLimit = context.limit - 1;
    let page: Awaited<ReturnType<ComposerAccountMentionSource['search']>>;
    try {
        page = await source.search({
            query: context.scopedQuery,
            limit: candidateLimit,
            ...(context.signal ? { signal: context.signal } : {}),
        });
    } catch (error) {
        // A superseded query is not a failure the author needs to recover from.
        if (context.signal?.aborted) throw error;
        return [{
            kind: 'accountMention',
            key: 'status:retry',
            text: '',
            label: t('session.collaboration.discussion.retry'),
            icon: React.createElement(Icon, { name: 'arrow-clockwise', size: 16 }),
            listStatus: { kind: 'retry', retry: source.retry },
        }];
    }
    const seen = new Set<string>();
    const out: AutocompleteSuggestion[] = [];
    for (const candidate of page.candidates) {
        if (out.length >= candidateLimit) break;
        if (seen.has(candidate.accountId)) continue;
        seen.add(candidate.accountId);
        const name = formatSessionResponsibilityName(candidate.profile);
        const mention = buildDiscussionAccountMentionPayload(candidate.accountId, name);
        const description = [
            candidate.profile.username ? `@${candidate.profile.username}` : null,
            formatSessionResponsibilityAccessHint(candidate.accessHint),
        ].filter((part): part is string => part !== null).join(' · ');
        out.push({
            kind: 'accountMention',
            key: candidate.accountId,
            text: formatInlineReferenceTokenV1(mention),
            label: name,
            ...(description ? { description } : {}),
            icon: React.createElement(Avatar, {
                id: candidate.accountId,
                size: 20,
                imageUrl: candidate.profile.avatarUrl,
            }),
            structuredInput: mention,
        });
    }
    if (page.hasMore || page.candidates.length > candidateLimit) {
        out.push({
            kind: 'accountMention',
            key: 'status:narrow',
            text: '',
            label: t('agentInput.suggestionTypeMoreToNarrow'),
            listStatus: { kind: 'narrow' },
        });
    }
    return out;
}

/** A list-state row is never inserted: Retry searches again, "Type more" leaves the text as it is. */
async function applyAccountMentionSelection(
    args: ComposerSuggestionApplySelectionArgs,
): Promise<ComposerSuggestionSelectionResult> {
    const status = args.suggestion.listStatus;
    if (!status) return { handled: false };
    if (status.kind === 'retry') status.retry();
    return { handled: false, preserveInput: true };
}

/**
 * Per-trigger row budget (D-22).
 *
 * `CommandMenu` plain-maps sections up to the SelectionList virtualization
 * threshold, so the sum of the limits a single trigger can produce is the real
 * ceiling on mounted rows of the kind sections.
 * A global `slice(0, 40)` is forbidden: it would let an earlier section starve a
 * later one, which is INV-2 again by another route. `suggestions.sectioned.test.ts`
 * enforces the bound per trigger.
 */
export const COMPOSER_SUGGESTION_TRIGGER_ROW_BUDGET = 48;

const COMPOSER_SUGGESTION_KIND_DEFINITIONS = {
    file: {
        id: 'file',
        limit: 12,
        sectionTitleKey: 'agentInput.suggestionGroups.files',
        resolve: resolveFileSuggestions,
    },
    vendorPlugin: {
        id: 'vendorPlugin',
        scopes: ['plugin', 'plugins'],
        catalog: 'vendorPlugins',
        limit: 12,
        sectionTitleKey: 'agentInput.suggestionGroups.plugins',
        icon: () => React.createElement(Icon, { name: 'puzzle-piece', size: 16 }),
        resolve: resolveVendorPluginSuggestions,
    },
    session: {
        id: 'session',
        scopes: [SESSION_SUGGESTION_SCOPE],
        limit: 8,
        sectionTitleKey: 'agentInput.suggestionGroups.sessions',
        // The fallback only. Rows normally carry their session's provider logo; this is
        // what a session whose flavor names no known provider falls back to.
        icon: () => React.createElement(Icon, { name: 'chat-circle', size: 16 }),
        resolve: resolveSessionSuggestions,
    },
    discussion: {
        id: 'discussion',
        limit: 8,
        sectionTitleKey: 'session.collaboration.discussion.title',
        resolve: resolveDiscussionSuggestions,
    },
    composerReference: {
        id: 'composerReference',
        // Built-in @ kinds consume 40 rows; keep the external reference bounded to
        // the remaining eight so the mounted picker ceiling stays 48 (D-22).
        limit: 8,
        sectionTitleKey: 'agentInput.suggestionGroups.references',
        icon: () => React.createElement(Icon, { name: 'link', size: 16 }),
        resolve: resolveComposerReferenceSuggestions,
        applySelection: applySelectionEffect,
    },
    skill: {
        id: 'skill',
        catalog: 'skills',
        limit: 12,
        // Account library reads include HTTP pages and encrypted headers, not only daemon RPC.
        coldStartWait: 'producer',
        sectionTitleKey: 'agentInput.suggestionGroups.skills',
        icon: () => React.createElement(Icon, { name: 'sparkle', size: 16 }),
        resolve: resolveSkillSuggestions,
        applySelection: applySelectionEffect,
    },
    slashCommand: {
        id: 'slashCommand',
        catalog: 'commands',
        limit: 8,
        sectionTitleKey: 'agentInput.suggestionGroups.commands',
        resolve: resolveSlashCommandSuggestions,
        applySelection: applySlashCommandSelection,
    },
    wayOfWorking: {
        id: 'wayOfWorking',
        limit: 5,
        sectionTitleKey: 'homeComposer.ways.title',
        resolve: resolveWayOfWorkingSuggestions,
        applySelection: applyWayOfWorkingSelection,
    },
    accountMention: {
        id: 'accountMention',
        limit: 12,
        sectionTitleKey: 'agentInput.suggestionGroups.people',
        resolve: resolveAccountMentionSuggestions,
        applySelection: applyAccountMentionSelection,
    },
    expression: {
        id: 'expression',
        limit: EXPRESSION_SHORTCODE_RESULT_LIMIT,
        coldStartWait: 'producer',
        sectionTitleKey: 'agentInput.expressions.typeEmoji',
        resolve: async (context) => context.expressionAttachments === false
            ? resolveExpressionShortcodeSuggestions(context.query, context.limit)
            : readExpressionShortcodeSuggestions(context.query, context.limit, context.signal, context.publish, context.accountLifetime),
        applySelection: async (args) => {
            const ref = args.suggestion.expressionRef;
            if (!ref || !args.onExpressionAttachment) return { handled: false };
            const sticker = args.suggestion.expressionItemType === 'sticker';
            const typeLabel = sticker
                ? t('agentInput.expressions.typeSticker')
                : t('agentInput.expressions.typeEmoji');
            args.onExpressionAttachment(
                buildExpressionAttachment(ref, typeLabel, args.suggestion.expressionItemType),
                resolveExpressionAttachmentDelivery(sticker ? 'send' : 'draft', args.expressionMediaDelivery),
            );
            const start = args.activeWord?.offset ?? args.selection.start;
            const end = args.activeWord?.endOffset ?? args.selection.end;
            return {
                handled: true,
                text: args.inputText.slice(0, start) + args.inputText.slice(end),
                cursorPosition: start,
            };
        },
    },
} as const satisfies Record<ComposerSuggestionKindId, ComposerSuggestionKindDefinition>;

export function resolveComposerSuggestionKind(
    id: ComposerSuggestionKindId,
): ComposerSuggestionKindDefinition {
    return COMPOSER_SUGGESTION_KIND_DEFINITIONS[id];
}

/** The eligible kind definitions a host offers for one trigger, in declaration order. */
export function resolveComposerSuggestionKindsForTrigger(
    kinds: readonly ComposerSuggestionKindId[],
    trigger: ComposerSuggestionTrigger,
): readonly ComposerSuggestionKindDefinition[] {
    return resolveComposerSuggestionKindIdsForTrigger(kinds, trigger).map(resolveComposerSuggestionKind);
}

/**
 * Matches a scope alias at the head of a query (`plugin:foo` -> plugin, `foo`).
 * A scope alias narrows the trigger to exactly one kind by explicit user intent;
 * it is not the implicit heuristic suppression INV-2 forbids.
 */
export function resolveComposerSuggestionScope(
    trigger: ComposerSuggestionTrigger,
    query: string,
): Readonly<{ scope: string | null; scopedQuery: string; kind: ComposerSuggestionKindId | null }> {
    for (const id of COMPOSER_SUGGESTION_KIND_IDS) {
        if (!resolveComposerSuggestionTriggersForKind(id).includes(trigger)) continue;
        const scopes = resolveComposerSuggestionKind(id).scopes;
        if (!scopes) continue;
        for (const scope of scopes) {
            const prefix = `${scope}:`;
            if (query.startsWith(prefix)) {
                return { scope, scopedQuery: query.slice(prefix.length), kind: id };
            }
        }
    }
    return { scope: null, scopedQuery: query, kind: null };
}
