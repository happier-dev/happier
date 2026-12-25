import type { MachineResourceSummaryV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';

import { WEEKLY_STORAGE_REVIEW_PROMPT } from '@/components/automations/storage/weeklyStorageReviewTemplate';
import type { HomeComposerSuggestionPlacement } from '@/components/hub/composer/suggestions/homeComposerSuggestions';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { t } from '@/text';

export type MachineResourceSuggestionMachine = HomeComposerSuggestionPlacement & Readonly<{ serverId: string; name: string }>;
export type MachineResourceSuggestionKind = 'memory' | 'disk' | 'storage' | 'leftBehind' | 'guard' | 'overview'
    | 'processes' | 'weeklyReview' | 'lastReport' | 'lastStorageReport' | 'notifyWhenBack'
    | 'setupDocker' | 'setupReview' | 'setupHarden' | 'securityAccess' | 'securityNetwork' | 'securityUpdates';

/** The kinds whose prompt names the machine (every one but the Automation and the asleep/back notifications). */
type MachineResourceSuggestionPromptKind = Exclude<MachineResourceSuggestionKind, 'weeklyReview' | 'notifyWhenBack'>;

/** The kinds a compact chip names in a few words (lab b1 `ask`); the prompt it fills still names the machine. */
const SHORT_TITLE_KINDS = ['memory', 'disk', 'storage', 'leftBehind', 'guard', 'overview', 'processes', 'lastReport',
    'lastStorageReport', 'notifyWhenBack'] as const satisfies readonly MachineResourceSuggestionKind[];
type ShortTitleKind = typeof SHORT_TITLE_KINDS[number];
const isShortTitleKind = (kind: MachineResourceSuggestionKind): kind is ShortTitleKind =>
    (SHORT_TITLE_KINDS as readonly MachineResourceSuggestionKind[]).includes(kind);

/** What the open tab is about: its Ask block suggests that subject (the resource tabs share resource prompts). */
export type MachineResourceSuggestionSubject = 'resources' | 'setup' | 'security';
const SUBJECT_PROMPTS = {
    setup: ['setupDocker', 'setupReview', 'setupHarden'],
    security: ['securityAccess', 'securityNetwork', 'securityUpdates'],
} as const satisfies Record<Exclude<MachineResourceSuggestionSubject, 'resources'>, readonly MachineResourceSuggestionKind[]>;

/** Each prompt's glyph says what it asks about (lab `ra` A1): ink only, one family, never a type tint. */
export const MACHINE_RESOURCE_SUGGESTION_ICON = {
    memory: 'cpu', disk: 'hard-drives', storage: 'hard-drives', leftBehind: 'stop-circle', guard: 'shield',
    overview: 'pulse', processes: 'chart-line', weeklyReview: 'calendar', lastReport: 'clock',
    lastStorageReport: 'hard-drives', notifyWhenBack: 'bell',
    setupDocker: 'cube', setupReview: 'list-checks', setupHarden: 'lock', securityAccess: 'users', securityNetwork: 'globe',
    securityUpdates: 'arrow-circle-up',
} as const satisfies Record<MachineResourceSuggestionKind, string>;

export type MachineResourceComposerSuggestion = Readonly<{
    id: string;
    source: 'machineResources';
    kind: MachineResourceSuggestionKind;
    machine: MachineResourceSuggestionMachine;
    title: string;
    reason: string;
    intent?: 'automation';
    fill: Readonly<{ text: string; placement: HomeComposerSuggestionPlacement | null }>;
}>;

/** Facts from the existing tab/store owners. Severity is already decided by the vitals owner. */
export type MachineResourceSuggestionFacts = Readonly<{
    machine: MachineResourceSuggestionMachine;
    online: boolean;
    /** The presence owner says this Home cannot reach a still-present machine. */
    unreachableFromHome?: boolean;
    /** Offline because it is asleep (its native power state): it wakes, it does not come back. */
    asleep?: boolean;
    /** A resource sample retained by this app session, not just a daemon publication. */
    hasLastReport?: boolean;
    memoryPressure?: MachineResourceSummaryV1['memory']['pressure'];
    disk?: Readonly<Pick<MachineResourceSummaryV1['disk'], 'availableBytes' | 'totalBytes' | 'tone'>>;
    happierStorageBytes?: number | null;
    leftBehindCount?: number | null;
    /** Guard is on (any of its rules), from its one owner `isMachineGuardOn`. */
    guardOn?: boolean | null;
    /** The canonical attention owner explicitly reported calm; absence never claims calm. */
    calm?: boolean;
    automationsEnabled?: boolean;
    /** The open tab's subject; resource tabs when absent. */
    subject?: MachineResourceSuggestionSubject;
    /** Chips on the Overview's compact Ask line: short titles; each still fills its full prompt. */
    compact?: boolean;
}>;

/** Three current-report prompts online; offline, only prompts backed by retained reports. No side effects. */
export function deriveMachineResourceSuggestions(
    facts: MachineResourceSuggestionFacts,
    previous?: readonly MachineResourceComposerSuggestion[],
): readonly MachineResourceComposerSuggestion[] {
    // Compare the complete three-slot output, after priority and formatting. Raw facts can change
    // without changing a shown prompt; machine placement, language and fill intent still invalidate it.
    const retain = (next: readonly MachineResourceComposerSuggestion[]) =>
        previous && sameStrictJsonValue(previous, next, { omitUndefinedObjectMembers: true }) ? previous : next;
    const machine = facts.machine;
    const placement: HomeComposerSuggestionPlacement | null = facts.online
        ? { serverId: machine.serverId, machineId: machine.machineId, directory: machine.directory }
        : null;
    // An asleep machine's "Tell me when it wakes" is already short; its compact chip keeps it.
    const shortTitle = (kind: MachineResourceSuggestionKind): string | null => facts.compact && isShortTitleKind(kind)
        && !(kind === 'notifyWhenBack' && facts.asleep) ? t(`machineResources.askSuggestions.short.${kind}`) : null;
    const make = (kind: MachineResourceSuggestionKind, title: string, reason: string, text = title): MachineResourceComposerSuggestion => ({
        id: `machineResources:${machine.serverId ?? ''}:${machine.machineId}:${kind}`,
        source: 'machineResources', kind, machine, title: shortTitle(kind) ?? title, reason,
        ...(kind === 'weeklyReview' ? { intent: 'automation' as const } : {}),
        fill: { text, placement: kind === 'weeklyReview' ? null : placement },
    });
    // The block sits on the Machine's own page: its tiles say "this machine"; the prompt each fills names it.
    const here = { machine: t('machine.thisMachineInSentence'), here: true };
    const ask = (kind: MachineResourceSuggestionPromptKind, reason: string) =>
        make(kind, t(`machineResources.askSuggestions.prompts.${kind}`, here), reason,
            t(`machineResources.askSuggestions.prompts.${kind}`, { machine: machine.name }));
    if (!facts.online) {
        // The block's description already says the machine is offline: its tiles do not repeat the cause.
        const reason = '';
        const notify = (subject: typeof here | { machine: string }) => facts.asleep ? t('machineResources.askSuggestions.prompts.notifyWhenWakes')
            : t('machineResources.askSuggestions.prompts.notifyWhenBack', subject);
        return retain([
            ...(facts.hasLastReport ? [ask('lastReport', reason)] : []),
            ...(facts.happierStorageBytes != null ? [ask('lastStorageReport', reason)] : []),
            ...(facts.unreachableFromHome ? [] : [make('notifyWhenBack', notify(here), reason,
                `${notify({ machine: machine.name })}. ${t('machineResources.askSuggestions.prompts.notifyWhenBackConsent', { machine: machine.name })}\nsettings.set ${JSON.stringify({ anchor: 'notifications.machineOffline', key: machine.machineId, value: true })}`)]),
        ]);
    }

    if (facts.subject === 'setup' || facts.subject === 'security') {
        const reason = t(`machineResources.askSuggestions.reasons.${facts.subject}`);
        return retain(SUBJECT_PROMPTS[facts.subject].map(kind => ask(kind, reason)));
    }

    const suggestions: MachineResourceComposerSuggestion[] = [];
    if (facts.memoryPressure === 'critical' || facts.memoryPressure === 'elevated') {
        suggestions.push(ask('memory', t('machineResources.askSuggestions.reasons.memory')));
    }
    if (facts.disk && facts.disk.tone !== 'calm' && facts.disk.availableBytes !== null) {
        suggestions.push(ask('disk',
            t('machineResources.askSuggestions.reasons.disk', { amount: formatHappierDataBytes(facts.disk.availableBytes, { kind: 'storage' }) })));
    }
    if (facts.leftBehindCount != null && facts.leftBehindCount > 0) {
        suggestions.push(ask('leftBehind', t('machineResources.askSuggestions.reasons.leftBehind', { count: facts.leftBehindCount })));
    }
    if (facts.guardOn === false) {
        suggestions.push(ask('guard', t('machineResources.askSuggestions.reasons.guard')));
    }
    if (facts.happierStorageBytes != null && facts.happierStorageBytes > 0) {
        suggestions.push(ask('storage',
            t('machineResources.askSuggestions.reasons.storage', { amount: formatHappierDataBytes(facts.happierStorageBytes, { kind: 'storage' }) })));
    }
    if (facts.automationsEnabled) {
        suggestions.push(make('weeklyReview', t('machineResources.askSuggestions.prompts.weeklyReview'),
            t('machineResources.askSuggestions.reasons.weeklyReview'), WEEKLY_STORAGE_REVIEW_PROMPT));
    }
    const reason = t(facts.calm ? 'machineResources.askSuggestions.reasons.calm' : 'machineResources.askSuggestions.reasons.currentReport');
    suggestions.push(ask('overview', reason));
    if (!suggestions.some((suggestion) => suggestion.kind === 'storage')) {
        suggestions.push(ask('storage', reason));
    }
    suggestions.push(ask('processes', reason));
    // The Ask block has three suggestion slots (AGW-11); this is presentation, not a cleanup-set limit.
    return retain(suggestions.slice(0, 3));
}
