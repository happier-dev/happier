import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import type { SpawnCapabilitiesPreviewOutputV1, SessionCapabilitiesGetOutputV1 } from '@happier-dev/protocol/actions/specs/sessionCapabilities';
import type { SessionSkillPlanV1 } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';
import type { SessionCapabilityOverrideV1, SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { resolveSessionCapabilityItemSelected } from '@/sync/domains/capabilities/session/sessionCapabilitiesQuery';
import type { ReachContextV1 } from '@happier-dev/protocol/reach/resolveReachV1';
import type { ReachRulesV1 } from '@happier-dev/protocol/reach/reachRuleV1';
import type { CapabilityApplyTimingV1 } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import type { PluginProjectScopeV1 } from '@happier-dev/protocol/plugins/availability/v1';
import type { CapabilityCost } from '@/components/capabilities/facts/CapabilityFacts';
import { pickMostBlockingCapabilityStatus, presentCapabilityStatus, type CapabilityStatus } from '@/components/capabilities/status/capabilityStatusPresentation';
import { shortWhereItsOn, type WhereItsOnNames } from '@/components/capabilities/where/whereItsOnPresentation';
import { t } from '@/text';
import { sessionCapabilityApplyNotice, type SessionCapabilityApplyNotice, type SessionCapabilityApplyChange } from './sessionCapabilityApplyNotice';

export type SessionCapabilitiesViewInput = Extract<SpawnCapabilitiesPreviewOutputV1 | SessionCapabilitiesGetOutputV1, { ok: true }>;
type PendingMcpSignIn = Readonly<{ authorizationUrl: string; cancel: () => Promise<void> }>;
export type SessionCapabilityRowModel = Readonly<{
    key: string; id: string; kind: 'skill' | 'mcp_server' | 'native_skill'; title: string;
    mark: 'none' | Readonly<{ mcpServerId: string }>;
    line2: Readonly<{ kind: 'status'; status: CapabilityStatus }> | Readonly<{ kind: 'change'; change: 'added' | 'turned_off' }>
        | Readonly<{ kind: 'cost'; cost: CapabilityCost }> | null;
    scope: string;
    action: Readonly<{ kind: 'fix'; status: CapabilityStatus }> | Readonly<{ kind: 'turn_on'; state: 'inherit' | 'on' }>
        | Readonly<{ kind: 'remove' | 'none' }>;
    pendingSignIn?: PendingMcpSignIn;
    mixedLabel?: string;
    removalState?: 'off';
    dimmed: boolean; readOnlyReason: 'viewer' | 'new_sessions_only' | 'masked' | 'native_disable_unsupported' | null;
}>;
/**
 * What this device last saw of one Session's sheet, kept in memory by the Session's chip while it lives, so a reopened
 * sheet holds the size it had and still shows the cost facts it knew while the re-read runs. Not persisted and never
 * the authority: any fresh read replaces it.
 */
export type SessionCapabilitiesLastKnown = Readonly<{
    rows: Readonly<{ skills: number; mcp: number }>;
    costs: ReadonlyMap<string, CapabilityCost>;
}>;
export type SessionCapabilityAddItem = Readonly<{ kind: 'skill' | 'mcp_server'; id: string; title: string; readOnlyReason: SessionCapabilityRowModel['readOnlyReason'] }>;
type AccountPreview = Readonly<{ machineError: string | null; machineSelected: boolean; portableOnly: boolean }>;

export type SessionCapabilitiesModel = Readonly<{
    accountPreview?: AccountPreview;
    chipLabel: string; counts: Readonly<{ skills: number; mcp: number }>; attention: boolean;
    groups: readonly Readonly<{ kind: 'skills' | 'mcp'; title: string; trailing: string;
        rows: readonly SessionCapabilityRowModel[]; nativeRow: Readonly<{ machineName: string; agentName: string; rows: readonly SessionCapabilityRowModel[] }> | null }>[];
    addItems: readonly SessionCapabilityAddItem[];
    /** The one apply line (`sessionCapabilityApplyNotice`); `pendingNote` is its text. */
    applyNotice: SessionCapabilityApplyNotice | null;
    pendingNote: string | null; costLine: string; costKnown: boolean;
    state: 'resolving' | 'ready' | 'machine_unreachable' | 'error';
}>;
export type SessionCapabilitiesModelInput = Readonly<{
    view: SessionCapabilitiesViewInput | null; state: SessionCapabilitiesModel['state'];
    accountPreview?: AccountPreview;
    selection?: SessionCapabilitySelectionV1; context?: ReachContextV1;
    /** Several Sessions edited at once: an item that differs between them reads "On in 2 of 6 sessions". */
    bulk?: Readonly<{
        selections: readonly SessionCapabilitySelectionV1[];
        policyPreviews?: readonly SessionCapabilitiesViewInput[];
        sharedNativeSource?: boolean;
    }>;
    skillPlan?: SessionSkillPlanV1 | null;
    mcpStatus(serverId: string): readonly CapabilityStatus[];
    pendingMcpSignIn?: PendingMcpSignIn & Readonly<{ serverId: string }>;
    skillStatus(skillId: string): readonly CapabilityStatus[];
    /** Null means the catalog has no known value yet, rather than a known empty rules list. */
    rules(kind: 'skill' | 'mcp_server', id: string): ReachRulesV1 | null;
    /** Plugin Account intent. Undefined means its project scope is still unknown. */
    mcpProjectScope?: (serverId: string) => PluginProjectScopeV1 | null | undefined;
    cost?: (kind: 'skill' | 'mcp_server', id: string) => CapabilityCost | null;
    names: WhereItsOnNames; readOnly: boolean;
    nativeSkills?: Readonly<{ items: readonly Readonly<{ name: string; path: string }>[]; canDisable: boolean; machineName: string; agentName: string;
        applyTiming: CapabilityApplyTimingV1 }>;
    applyState?: Readonly<{
        pendingApply: Extract<SessionCapabilitiesGetOutputV1, { ok: true }>['pendingApply'];
        applyTiming: Readonly<{ mcp: CapabilityApplyTimingV1; skills: CapabilityApplyTimingV1 }> | null;
    }>;
    change?: SessionCapabilityApplyChange | null; machineOnline?: boolean | null; machineName?: string; turnSettled?: boolean;
}>;

const COMPACT_TOKEN_COUNT = Object.freeze({ notation: 'compact', maximumFractionDigits: 1 } as const);

function formatTokenCount(value: number): string {
    return formatWithCachedNumberFormatter(value, undefined, COMPACT_TOKEN_COUNT).toLowerCase();
}

export type SessionCapabilitiesChipSummary = Readonly<{
    chipLabel: string;
    counts: Readonly<{ skills: number; mcp: number }>;
    attention: boolean;
    applyNotice: SessionCapabilityApplyNotice | null;
    state: SessionCapabilitiesModel['state'];
}>;

const maskedSkillIdsCache = new WeakMap<SessionSkillPlanV1, ReadonlySet<string> | null>();

function readMaskedSkillIds(plan: SessionSkillPlanV1 | null | undefined): ReadonlySet<string> | null {
    if (!plan || plan.items.length === 0) return null;
    const cached = maskedSkillIdsCache.get(plan);
    if (cached !== undefined) return cached;
    let masked: Set<string> | null = null;
    for (let i = 0; i < plan.items.length; i += 1) {
        const fact = plan.items[i]!;
        if (fact.state === 'masked_by_native') {
            if (masked === null) masked = new Set<string>();
            masked.add(fact.skillId);
        }
    }
    maskedSkillIdsCache.set(plan, masked);
    return masked;
}

type IndexedCapabilitySelection = Readonly<{
    excludeSkillIds: ReadonlySet<string> | null;
    includeSkillIds: ReadonlySet<string> | null;
    excludeMcpIds: ReadonlySet<string> | null;
    includeMcpIds: ReadonlySet<string> | null;
    excludeNativeSkillNames: ReadonlySet<string> | null;
    managedServersEnabled: boolean;
}>;

function indexCapabilitySelection(selection: SessionCapabilitySelectionV1): IndexedCapabilitySelection {
    const skills = selection.skills;
    const mcp = selection.mcp;
    return {
        excludeSkillIds: skills?.forceExcludeSkillIds && skills.forceExcludeSkillIds.length > 0 ? new Set(skills.forceExcludeSkillIds) : null,
        includeSkillIds: skills?.forceIncludeSkillIds && skills.forceIncludeSkillIds.length > 0 ? new Set(skills.forceIncludeSkillIds) : null,
        excludeMcpIds: mcp?.forceExcludeServerIds && mcp.forceExcludeServerIds.length > 0 ? new Set(mcp.forceExcludeServerIds) : null,
        includeMcpIds: mcp?.forceIncludeServerIds && mcp.forceIncludeServerIds.length > 0 ? new Set(mcp.forceIncludeServerIds) : null,
        excludeNativeSkillNames: skills?.excludeNativeSkillNames && skills.excludeNativeSkillNames.length > 0 ? new Set(skills.excludeNativeSkillNames) : null,
        managedServersEnabled: mcp?.managedServersEnabled !== false,
    };
}

function readIndexedOverride(
    indexed: IndexedCapabilitySelection,
    kind: 'skill' | 'mcp_server' | 'native_skill',
    id: string,
): SessionCapabilityOverrideV1 {
    if (kind === 'native_skill') return indexed.excludeNativeSkillNames?.has(id) ? 'off' : 'inherit';
    const excludes = kind === 'mcp_server' ? indexed.excludeMcpIds : indexed.excludeSkillIds;
    if (excludes?.has(id)) return 'off';
    const includes = kind === 'mcp_server' ? indexed.includeMcpIds : indexed.includeSkillIds;
    return includes?.has(id) ? 'on' : 'inherit';
}

function pickNonQuietStatus(statuses: readonly CapabilityStatus[]): CapabilityStatus | null {
    if (statuses.length === 0) return null;
    let nonQuiet: CapabilityStatus[] | null = null;
    for (let i = 0; i < statuses.length; i += 1) {
        const status = statuses[i]!;
        if (presentCapabilityStatus(status, 'row').tone !== 'quiet') {
            if (nonQuiet === null) nonQuiet = [status];
            else nonQuiet.push(status);
        }
    }
    return nonQuiet === null ? null : pickMostBlockingCapabilityStatus(nonQuiet, 'row');
}

/**
 * Scalar chip summary for the always-mounted closed composer chip: counts, attention bit, and apply line
 * using the exact same selection and notice owners as `buildSessionCapabilitiesModel`, without building
 * groups, rows, sorting, scope words, or add items.
 */
export function buildSessionCapabilitiesChipSummary(input: SessionCapabilitiesModelInput): SessionCapabilitiesChipSummary {
    let skillCount = 0;
    let mcpCount = 0;
    let attention = false;
    const plan = input.skillPlan ?? input.view?.skills.plan;
    const maskedSkillIds = readMaskedSkillIds(plan);
    const indexedSelection = input.selection ? indexCapabilitySelection(input.selection) : null;
    if (input.view) {
        for (const item of input.view.skills.items) {
            const override = indexedSelection
                ? readIndexedOverride(indexedSelection, item.kind, item.id)
                : item.sessionOverride === 'added' ? 'on' : item.sessionOverride === 'removed' ? 'off' : 'inherit';
            const selected = indexedSelection
                ? resolveSessionCapabilityItemSelected(item, override, true)
                : item.selected;
            if (selected) skillCount += 1;
            if (!attention && (selected || override === 'off')) {
                const masked = maskedSkillIds !== null && maskedSkillIds.has(item.id);
                const status = pickNonQuietStatus(input.skillStatus(item.id))
                    ?? (masked ? { kind: 'masked' as const, ...(input.machineName ? { machineName: input.machineName } : {}) } : null);
                if (status && presentCapabilityStatus(status, 'row').tone === 'needs_you') attention = true;
            }
        }
        for (const item of input.view.mcp.items) {
            const override = indexedSelection
                ? readIndexedOverride(indexedSelection, item.kind, item.id)
                : item.sessionOverride === 'added' ? 'on' : item.sessionOverride === 'removed' ? 'off' : 'inherit';
            const selected = indexedSelection
                ? resolveSessionCapabilityItemSelected(item, override, indexedSelection.managedServersEnabled)
                : item.selected;
            if (selected) mcpCount += 1;
            if (!attention && (selected || override === 'off')) {
                const status = pickNonQuietStatus(input.mcpStatus(item.id));
                if (status && presentCapabilityStatus(status, 'row').tone === 'needs_you') attention = true;
            }
        }
    }
    const pendingApply = input.applyState?.pendingApply ?? (input.view && 'pendingApply' in input.view ? input.view.pendingApply : { mcp: false, skills: false });
    const timing = input.applyState?.applyTiming ?? input.view?.applyTiming ?? null;
    const applyTiming = timing && input.change?.kind === 'native_skill'
        ? { ...timing, skills: input.nativeSkills?.applyTiming ?? timing.mcp } : timing;
    const applyNotice = sessionCapabilityApplyNotice({
        pendingApply,
        applyTiming,
        change: input.change ?? null,
        machineOnline: input.machineOnline === undefined ? true : input.machineOnline,
        machineName: input.machineName ?? '',
        turnSettled: input.turnSettled === true,
    });
    return {
        chipLabel: t('capabilities.session.counts', { skills: skillCount, mcp: mcpCount }),
        counts: { skills: skillCount, mcp: mcpCount },
        attention,
        applyNotice,
        state: input.state,
    };
}

/** Presentation only. Reach, optimistic overrides, statuses and apply timing retain their existing owners. */
export function buildSessionCapabilitiesModel(input: SessionCapabilitiesModelInput): SessionCapabilitiesModel {
    const skills: SessionCapabilityRowModel[] = [], mcp: SessionCapabilityRowModel[] = [], addItems: SessionCapabilityAddItem[] = [];
    let attention = false, skillCount = 0, mcpCount = 0, perTurn = 0, costKnown = input.view !== null;
    const plan = input.skillPlan ?? input.view?.skills.plan;
    const indexedSelection = input.selection ? indexCapabilitySelection(input.selection) : null;
    const indexedBulkSelections = input.bulk ? input.bulk.selections.map(indexCapabilitySelection) : null;
    const policyItems = new Map<SessionCapabilitiesViewInput, ReadonlyMap<string, SessionCapabilitiesViewInput['skills']['items'][number] | SessionCapabilitiesViewInput['mcp']['items'][number]>>();
    for (const policy of input.bulk?.policyPreviews ?? []) {
        if (!policyItems.has(policy)) {
            const byKey = new Map<string, SessionCapabilitiesViewInput['skills']['items'][number] | SessionCapabilitiesViewInput['mcp']['items'][number]>();
            for (const item of policy.skills.items) byKey.set(`${item.kind}:${item.id}`, item);
            for (const item of policy.mcp.items) byKey.set(`${item.kind}:${item.id}`, item);
            policyItems.set(policy, byKey);
        }
    }
    const maskedSkillIds = readMaskedSkillIds(plan);
    const processItem = (item: SessionCapabilitiesViewInput['skills']['items'][number] | SessionCapabilitiesViewInput['mcp']['items'][number]) => {
        const rules = input.rules(item.kind, item.id);
        const override = indexedSelection ? readIndexedOverride(indexedSelection, item.kind, item.id)
            : item.sessionOverride === 'added' ? 'on' : item.sessionOverride === 'removed' ? 'off' : 'inherit';
        // The Machine preview owns reach (including its normalized workspace). Both
        // chip and sheet overlay the same optimistic Session selection on that fact.
        const selected = indexedSelection ? resolveSessionCapabilityItemSelected(item, override,
            item.kind !== 'mcp_server' || indexedSelection.managedServersEnabled) : item.selected;
        const itemKey = `${item.kind}:${item.id}`;
        let onIn: number | undefined;
        if (indexedBulkSelections !== null) {
            let count = 0;
            const previews = input.bulk?.policyPreviews;
            for (let index = 0; index < indexedBulkSelections.length; index += 1) {
                const selection = indexedBulkSelections[index]!;
                const policy = previews?.[index];
                const policyItem = (policy && policyItems.get(policy)?.get(itemKey)) ?? item;
                if (resolveSessionCapabilityItemSelected(policyItem,
                    readIndexedOverride(selection, item.kind, item.id),
                    item.kind !== 'mcp_server' || selection.managedServersEnabled)) {
                    count += 1;
                }
            }
            onIn = count;
        }
        const mixed = onIn !== undefined && onIn > 0 && onIn < indexedBulkSelections!.length;
        const timing = input.view?.applyTiming[item.kind === 'mcp_server' ? 'mcp' : 'skills'];
        const masked = item.kind === 'skill' && (maskedSkillIds?.has(item.id) ?? false);
        const readOnlyReason = input.readOnly || (input.bulk?.policyPreviews && !item.selectable) ? 'viewer'
            : masked ? 'masked' : timing?.t === 'new_sessions_only' ? 'new_sessions_only' : null;
        if (!mixed && !selected && override !== 'off') {
            addItems.push({ kind: item.kind, id: item.id, title: item.title ?? item.name,
                readOnlyReason: !item.selectable ? 'viewer' : readOnlyReason });
            return;
        }
        if (selected) { if (item.kind === 'skill') skillCount++; else mcpCount++; }
        const statuses = item.kind === 'skill' ? input.skillStatus(item.id) : input.mcpStatus(item.id);
        // A skill the machine's own copy masks is read-only; its row says so rather than going silent.
        const status = pickNonQuietStatus(statuses)
            ?? (masked ? { kind: 'masked' as const, ...(input.machineName ? { machineName: input.machineName } : {}) } : null);
        if (status && presentCapabilityStatus(status, 'row').tone === 'needs_you') attention = true;
        const cost = input.cost?.(item.kind, item.id) ?? null;
        // Per-turn cost is what MCP servers add every turn; skills cost only when an Agent loads them.
        if (selected && item.kind === 'mcp_server') { if (cost?.tokensPerTurn === undefined) costKnown = false; else perTurn += cost.tokensPerTurn; }
        const change = override === 'on' ? 'added' : override === 'off' ? 'turned_off' : null;
        const decidedBy = item.decidedBy;
        const decidingRule = decidedBy ? rules?.find(rule => rule.id === decidedBy.ruleId) : null;
        let scopeLabel = '';
        if (override === 'on') {
            scopeLabel = t('capabilities.session.thisSession');
        } else if (rules !== null && (decidedBy ? decidingRule : !selected)) {
            // Without a deciding rule only a row that isn't on may say "Off".
            if (item.kind === 'mcp_server' && item.source === 'plugin' && decidingRule?.target.t === 'allMachines'
                && decidingRule.enabled && decidingRule.agentId === undefined) {
                // An Everywhere binding applies only where the plugin itself is admitted.
                const projectScope = input.mcpProjectScope?.(item.id);
                if (projectScope) {
                    scopeLabel = t('settingsPlugins.surfaces.projectScopeOnly', {
                        projects: projectScope.projectKeys.map(input.names.projectName).join(', '),
                    });
                } else if (projectScope === null) {
                    scopeLabel = shortWhereItsOn([decidingRule], input.names);
                }
            } else {
                scopeLabel = shortWhereItsOn(decidingRule ? [decidingRule] : [], input.names);
            }
        }
        const row: SessionCapabilityRowModel = { key: itemKey, id: item.id, kind: item.kind, title: item.title ?? item.name,
            mark: item.kind === 'mcp_server' ? { mcpServerId: item.id } : 'none',
            line2: status ? { kind: 'status', status } : change ? { kind: 'change', change } : cost ? { kind: 'cost', cost } : null,
            scope: scopeLabel,
            // An item's own fix (Sign in, Add key) is an Account action, so a row read-only for this session keeps it.
            action: readOnlyReason !== 'viewer' && status?.fix ? { kind: 'fix', status } : readOnlyReason ? { kind: 'none' }
                : !mixed && selected ? { kind: 'remove' } : { kind: 'turn_on',
                    // Clear a removal only when the Machine's deciding rule gives ON.
                    // An OFF/no-rule baseline needs a Session include to actually turn on.
                    state: !input.bulk && (decidingRule?.enabled ?? item.reason === 'rule_on') ? 'inherit' : 'on' },
            ...(item.kind === 'mcp_server' && readOnlyReason !== 'viewer' && input.pendingMcpSignIn?.serverId === item.id
                ? { pendingSignIn: input.pendingMcpSignIn } : {}),
            ...(mixed && input.bulk ? { mixedLabel: t('session.participants.bulk.onInSessions', { count: onIn ?? 0, total: input.bulk.selections.length }) } : {}),
            ...(input.bulk && (mixed || selected) ? { removalState: 'off' as const } : {}),
            dimmed: !mixed && !selected, readOnlyReason };
        (item.kind === 'skill' ? skills : mcp).push(row);
    };
    if (input.view) {
        for (const item of input.view.skills.items) processItem(item);
        for (const item of input.view.mcp.items) processItem(item);
    }
    const order = (left: SessionCapabilityRowModel, right: SessionCapabilityRowModel) => {
        const rank = (row: SessionCapabilityRowModel) => row.line2?.kind === 'status' ? 0 : row.line2?.kind === 'change' ? 1 : 2;
        return rank(left) - rank(right) || left.title.localeCompare(right.title);
    };
    skills.sort(order); mcp.sort(order); addItems.sort((a, b) => a.title.localeCompare(b.title));
    const nativeReadOnlyReason = input.nativeSkills
        ? (input.readOnly ? 'viewer' : input.nativeSkills.applyTiming.t === 'new_sessions_only' ? 'new_sessions_only'
            : !input.nativeSkills.canDisable ? 'native_disable_unsupported' : null)
        : null;
    const nativeRows = input.nativeSkills?.items.map((item): SessionCapabilityRowModel => {
        const off = indexedSelection?.excludeNativeSkillNames?.has(item.name) === true;
        let onIn = 0;
        let mixed = false;
        if (indexedBulkSelections !== null) {
            for (let i = 0; i < indexedBulkSelections.length; i += 1) {
                const selectionOff = indexedBulkSelections[i]!.excludeNativeSkillNames?.has(item.name) === true;
                if (!selectionOff) onIn += 1;
                if (selectionOff !== off) mixed = true;
            }
        }
        return { key: `native_skill:${item.name}`, id: item.name, kind: 'native_skill', title: item.name, mark: 'none',
            line2: off ? { kind: 'change', change: 'turned_off' } : null, scope: input.nativeSkills!.machineName,
            ...(mixed && input.bulk ? { mixedLabel: t('session.participants.bulk.onInSessions', { count: onIn, total: input.bulk.selections.length }),
                removalState: 'off' as const } : {}),
            dimmed: !mixed && off, readOnlyReason: nativeReadOnlyReason,
            action: nativeReadOnlyReason ? { kind: 'none' } : mixed || off ? { kind: 'turn_on', state: 'inherit' } : { kind: 'remove' } };
    });
    const pendingApply = input.applyState?.pendingApply ?? (input.view && 'pendingApply' in input.view ? input.view.pendingApply : { mcp: false, skills: false });
    const timing = input.applyState?.applyTiming ?? input.view?.applyTiming ?? null;
    // The view's skills timing describes library reload. Native overlays and MCP
    // share P2's launch-owned timing even before the native catalog is loaded.
    const applyTiming = timing && input.change?.kind === 'native_skill'
        ? { ...timing, skills: input.nativeSkills?.applyTiming ?? timing.mcp } : timing;
    const notice = sessionCapabilityApplyNotice({ pendingApply, applyTiming,
        change: input.change ?? null, machineOnline: input.machineOnline === undefined ? true : input.machineOnline, machineName: input.machineName ?? '', turnSettled: input.turnSettled === true });
    // A group whose rows can't change in this running session says so once, where its trailing words sit (INV-2).
    const newSessionsOnly = (rows: readonly SessionCapabilityRowModel[]) => rows.length > 0 && rows.every(row => row.readOnlyReason === 'new_sessions_only');
    const trailing = (rows: readonly SessionCapabilityRowModel[], words: string) => newSessionsOnly(rows)
        ? t('capabilities.session.apply.newSessionsOnly', { item: '', machine: '' }) : words;
    const knownPerTurnCost = costKnown && mcpCount > 0;
    const perTurnLabel = knownPerTurnCost ? t('capabilities.facts.tokensPerTurn', { count: formatTokenCount(perTurn) }) : '';
    return { chipLabel: t('capabilities.session.counts', { skills: skillCount, mcp: mcpCount }), counts: { skills: skillCount, mcp: mcpCount }, attention,
        groups: [{ kind: 'skills', title: t('capabilities.skills.title'), trailing: trailing(skills, t('capabilities.session.loadedWhenUsed')), rows: skills,
            nativeRow: nativeRows?.length && input.nativeSkills ? { machineName: input.nativeSkills.machineName, agentName: input.nativeSkills.agentName, rows: nativeRows } : null },
            { kind: 'mcp', title: t('capabilities.session.mcpServers'), trailing: trailing(mcp, perTurnLabel), rows: mcp, nativeRow: null }],
        addItems, applyNotice: notice, pendingNote: notice?.text ?? null, costKnown: knownPerTurnCost,
        ...(input.accountPreview ? { accountPreview: input.accountPreview } : {}),
        // Before the first preview there is nothing to be unknown about: the footer waits silently.
        costLine: knownPerTurnCost ? perTurnLabel
            : input.view === null && input.state === 'resolving' ? '' : t('capabilities.session.costUnknown'), state: input.state };
}
