import { isBackgroundOnlyWorkStatus, isWorkStatusFailure, isWorkStatusNeedsYou, type WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { t } from '@/text';

import type { WorkItem, WorkProjection } from './workProjection';

/** How one agent of this chat stands, in the order the line tells it: what is wrong or asks first. */
const STANDINGS = ['notStarted', 'silent', 'question', 'needsYou', 'ended', 'failed', 'working', 'waiting', 'paused', 'stopped', 'back'] as const;
type Standing = typeof STANDINGS[number];

const SAY: Readonly<Record<Standing, (count: number) => string>> = {
    notStarted: count => t('stepIn.line.notStarted', { count }),
    silent: count => t('stepIn.line.silent', { count }),
    question: count => t('sessionWork.needsYou.questions', { count }),
    needsYou: count => t('sessionWork.strip.needsYou', { count }),
    ended: count => t('stepIn.line.ended', { count }),
    failed: count => t('stepIn.line.failed', { count }),
    working: count => t('sessionWork.list.reportsWorking', { count }),
    waiting: count => t('stepIn.line.waiting', { count }),
    paused: count => t('stepIn.line.paused', { count }),
    stopped: count => t('stepIn.line.stopped', { count }),
    back: count => t('stepIn.line.back', { count }),
};
const ASKS: ReadonlySet<Standing> = new Set(['notStarted', 'silent', 'question', 'needsYou']);
/** Told by name where there is room. An ending without a result keeps its words, and nobody is named for it. */
const NAMED: ReadonlySet<Standing> = new Set(['question', 'needsYou', 'working', 'waiting', 'paused', 'back']);
/** The words that follow the names; those of the rest come first. */
const AFTER_NAMES: ReadonlySet<Standing> = new Set(['working', 'waiting', 'paused', 'stopped', 'back']);
/** Its helper is marked among the names, so the words stand at the line's end. */
const MARKED_ASKS: ReadonlySet<Standing> = new Set(['question', 'needsYou']);
const WAITS: ReadonlySet<string> = new Set(['queued', 'waiting', 'usage_limited', 'pending_input', 'waiting_for_capacity']);

function readStanding(status: WorkStatusPresentation, settled: boolean): Standing | null {
    if (isWorkStatusNeedsYou(status)) return status.attentionType === 'decision' ? 'question' : 'needsYou';
    if (status.state === 'dispatch_failed') return 'notStarted';
    if (isWorkStatusFailure(status)) return 'failed';
    if (status.state === 'stopped' || status.state === 'cancelled') return 'stopped';
    if (status.state === 'paused') return 'paused';
    if (settled) return 'back';
    if (status.bucket === 'offline' || WAITS.has(status.state)) return 'waiting';
    if (status.bucket === 'working') return 'working';
    if (status.state === 'interrupted' || status.state === 'expired') return 'ended';
    return status.bucket === 'finished' ? 'back' : null;
}

type WorkAgentsFact = Readonly<{ key: Standing | 'results'; text: string; asks: boolean }>;
export type WorkAgentsName = Readonly<{ item: WorkItem; standing: Standing }>;

export type WorkAgentsLine = Readonly<{
    /** The lead and everyone it has at work here. */
    agents: number;
    pieces: Readonly<{ done: number; total: number }> | null;
    working: boolean;
    facts: readonly WorkAgentsFact[];
    /** The same line with the helpers by name: whoever has none is still counted, and the lead is the chat itself. */
    named: Readonly<{
        before: readonly WorkAgentsFact[]; names: readonly WorkAgentsName[]; after: readonly WorkAgentsFact[];
        /** What waits for the person stands at the end, where the number of agents is otherwise. */
        asks: readonly WorkAgentsFact[];
    }> | null;
    /** The fact on a phone where another stands beside it. */
    resultsShort: string | null;
    /** The person stopped the lead's turn while helpers go on, so the way to stop them stands beside the line. */
    goesOnAfterStop: boolean;
}>;

/**
 * The line above the message field: how far the job is and how its agents stand, once each. It is there while a helper
 * is not settled, a Stop all still stands or results wait after a Stop; Workflows and commands have a line of their own.
 */
export function describeWorkAgents(input: Readonly<{
    projection: Pick<WorkProjection, 'sessions' | 'backgroundRuns' | 'agents' | 'summary'>;
    leadStatus: WorkStatusPresentation | null | undefined;
    silentKeys: ReadonlySet<string>;
    /** A Stop all still stands, so settled rows keep their line. */
    stopped: boolean;
    /** The lead's last turn was stopped and none runs since. */
    turnStopped?: boolean;
    /** Helper results that came back after a Stop and wait for the person's next message. */
    heldResults?: number;
}>): WorkAgentsLine | null {
    const { projection, leadStatus, silentKeys, heldResults = 0 } = input;
    const helpers: readonly WorkItem[] = [...projection.sessions, ...projection.backgroundRuns, ...projection.agents];
    const counts = new Map<Standing, number>();
    const unnamed = new Map<Standing, number>();
    const names: WorkAgentsName[] = [];
    const add = (standing: Standing | null, to = counts) => { if (standing) to.set(standing, (to.get(standing) ?? 0) + 1); };
    for (const item of helpers) {
        const standing = silentKeys.has(item.key) ? 'silent' : readStanding(item.status, item.settled === true);
        add(standing);
        if (standing === null || !NAMED.has(standing)) continue;
        if (item.unnamed) add(standing, unnamed);
        // Results that wait are said once, as what the person's next message brings.
        else if (standing !== 'back' || heldResults === 0) names.push({ item, standing });
    }
    const going = [...counts.keys()].some(standing => standing !== 'back' && standing !== 'stopped' && standing !== 'failed' && standing !== 'ended');
    if (heldResults === 0 && (helpers.length === 0 || (!going && !input.stopped))) return null;
    const goesOnAfterStop = input.turnStopped === true && !input.stopped && counts.has('working');
    // The lead's own result is the chat itself, and what it asks stands on the message field.
    const countLead = !isBackgroundOnlyWorkStatus(leadStatus);
    const lead = countLead && leadStatus ? readStanding(leadStatus, false) : null;
    if (lead === 'working' || lead === 'waiting' || lead === 'paused' || lead === 'stopped') add(lead);
    // Those that came back and wait are said once, as what the person's next message brings.
    const say = (key: Standing, count: number | undefined): readonly WorkAgentsFact[] => !count || (key === 'back' && heldResults > 0) ? []
        : [{ key, text: key === 'working' && goesOnAfterStop ? t('sessionWork.strip.stillWorking', { count }) : SAY[key](count), asks: ASKS.has(key) }];
    const results: readonly WorkAgentsFact[] = heldResults > 0 ? [{ key: 'results', text: t('stepIn.line.results', { count: heldResults }), asks: false }] : [];
    // After a Stop the line says how many go on; their names only follow it.
    const goOn = goesOnAfterStop ? say('working', counts.get('working')) : [];
    return {
        agents: helpers.length + 1,
        pieces: projection.summary.ready ?? null,
        working: (counts.get('working') ?? 0) > 0,
        facts: STANDINGS.flatMap(key => key === 'working' ? [...say(key, counts.get(key)), ...results] : say(key, counts.get(key))),
        named: names.length === 0 ? null : {
            before: [...STANDINGS.flatMap(key => AFTER_NAMES.has(key) || MARKED_ASKS.has(key) ? [] : say(key, counts.get(key))), ...goOn, ...results],
            names,
            after: STANDINGS.flatMap(key => !AFTER_NAMES.has(key) || (key === 'working' && goesOnAfterStop) ? []
                : say(key, (NAMED.has(key) ? unnamed : counts).get(key))),
            asks: [...MARKED_ASKS].flatMap(key => say(key, counts.get(key))),
        },
        resultsShort: heldResults > 0 ? t('stepIn.line.resultsShort', { count: heldResults }) : null,
        goesOnAfterStop,
    };
}
