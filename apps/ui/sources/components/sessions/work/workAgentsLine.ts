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

export type WorkAgentsLine = Readonly<{
    /** The lead and everyone it has at work here. */
    agents: number;
    pieces: Readonly<{ done: number; total: number }> | null;
    working: boolean;
    facts: readonly Readonly<{ key: Standing | 'results'; text: string; asks: boolean }>[];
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
    const add = (standing: Standing | null) => { if (standing) counts.set(standing, (counts.get(standing) ?? 0) + 1); };
    for (const item of helpers) add(silentKeys.has(item.key) ? 'silent' : readStanding(item.status, item.settled === true));
    const going = [...counts.keys()].some(standing => standing !== 'back' && standing !== 'stopped' && standing !== 'failed' && standing !== 'ended');
    if (heldResults === 0 && (helpers.length === 0 || (!going && !input.stopped))) return null;
    const goesOnAfterStop = input.turnStopped === true && !input.stopped && counts.has('working');
    // The lead's own result is the chat itself, and what it asks stands on the message field.
    const countLead = !isBackgroundOnlyWorkStatus(leadStatus);
    const lead = countLead && leadStatus ? readStanding(leadStatus, false) : null;
    if (lead === 'working' || lead === 'waiting' || lead === 'paused' || lead === 'stopped') add(lead);
    return {
        agents: helpers.length + 1,
        pieces: projection.summary.ready ?? null,
        working: (counts.get('working') ?? 0) > 0,
        facts: STANDINGS.flatMap((key): WorkAgentsLine['facts'] => {
            const count = counts.get(key);
            // Those that came back and wait are said once, as what the person's next message brings.
            const own: WorkAgentsLine['facts'] = !count || (key === 'back' && heldResults > 0) ? []
                : [{ key, text: key === 'working' && goesOnAfterStop ? t('sessionWork.strip.stillWorking', { count }) : SAY[key](count), asks: ASKS.has(key) }];
            return key === 'working' && heldResults > 0
                ? [...own, { key: 'results', text: t('stepIn.line.results', { count: heldResults }), asks: false }] : own;
        }),
        resultsShort: heldResults > 0 ? t('stepIn.line.resultsShort', { count: heldResults }) : null,
        goesOnAfterStop,
    };
}
