import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { pendingRequestOccurrenceFacts, pendingRequestOccurrenceKey, type PendingRequestOccurrence } from '@happier-dev/session-core/pending';
import { isMorningDigestWorkflowV1, prepareMorningDigestScheduleV1, readMorningDigestLeadsV1 } from '@happier-dev/protocol/workflows/builtins/morningDigest';
import type { MorningDigestV1 } from '@happier-dev/protocol/workflows/builtins/morningDigestProjection';
import type {
    WorkflowTriggerAddRequestV1,
    WorkflowTriggerSetV1,
    WorkflowTriggerUpdateRequestV1,
} from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';

import { buildTriggerDefinition, type TriggerWhenValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { buildSimpleScheduleCron } from '@/components/workflows/triggers/triggerSchedule';

export type MorningBriefWhen = Extract<TriggerWhenValue, { kind: 'schedule' }>;
export type MorningBriefSchedule = Readonly<{
    set: WorkflowTriggerSetV1;
    trigger: Extract<WorkflowTriggerSetV1['triggers'][number], { kind: 'schedule' }>;
    leads: readonly string[];
}>;

export function isMorningBriefOn({ set, trigger }: MorningBriefSchedule): boolean {
    return set.enabled && trigger.enabled;
}

/** The person's brief that comes by itself: the one that is on, else the one turned off last. A brief made once for a date doesn't repeat. */
export function findMorningBrief(sets: readonly WorkflowTriggerSetV1[]): MorningBriefSchedule | null {
    const found: MorningBriefSchedule[] = [];
    for (const set of sets) {
        if (set.health !== 'available' || set.target?.kind !== 'inline' || !isMorningDigestWorkflowV1(set.target.definition)) continue;
        const leads = readMorningDigestLeadsV1(set.context?.inputs)?.map(lead => lead.sessionId) ?? [];
        for (const trigger of set.triggers) if (trigger.kind === 'schedule' && trigger.schedule.kind !== 'once') found.push({ set, trigger, leads });
    }
    return found.find(isMorningBriefOn) ?? found[0] ?? null;
}

export function createMorningBriefWhen(timezone: string): MorningBriefWhen {
    const schedule = { repeat: 'daily', day: 1, hour: 9, minute: 0 } as const;
    return { kind: 'schedule', schedule, expression: buildSimpleScheduleCron(schedule), timezone };
}

/** Turning it on, or changing it, with the leads, time and computer the person has in front of them. */
export function buildMorningBriefWrite(input: Readonly<{
    name: string;
    leads: readonly string[];
    /** The Home of the leads, as any device knows it. */
    homeId: string;
    when: MorningBriefWhen;
    project: WorkflowRunsOnTargetV1 | null;
    existing: MorningBriefSchedule | null;
}>): Readonly<{ kind: 'add'; request: WorkflowTriggerAddRequestV1 }> | Readonly<{ kind: 'update'; request: WorkflowTriggerUpdateRequestV1 }> | null {
    const { existing, project } = input;
    const trigger = buildTriggerDefinition({ when: input.when, enabled: true, sessionId: null });
    if (trigger?.kind !== 'schedule' || project === null || input.leads.length === 0) return null;
    const prepared = prepareMorningDigestScheduleV1({ project, trigger, leads: input.leads.map(sessionId => ({ serverId: input.homeId, sessionId })) });
    if (!existing) return { kind: 'add', request: { ...prepared, display: deriveAutomationDefinitionDisplayV1({ title: input.name }), actionApproval: 'automatic' } };
    const { enabled, ...schedule } = trigger;
    return { kind: 'update', request: { automationId: existing.set.automationId, triggerId: existing.trigger.id, expectedRevision: existing.set.revision,
        patch: { enabled, target: prepared.target, project, inputs: prepared.inputs, trigger: schedule, actionApproval: 'automatic' } } };
}

type Change = MorningDigestV1['changes'][number];
type Result = MorningDigestV1['usefulResults'][number];
type Decision = MorningDigestV1['needsYou'][number]['decision'];

export function readMorningBriefDecisionOccurrence(serverId: string | undefined, sessionId: string, decision: Pick<Decision, 'requestId' | 'turnId' | 'requestCreatedAt' | 'at' | 'status'>): PendingRequestOccurrence {
    return { sessionId, requestId: decision.requestId, ...(serverId ? { serverId } : {}),
        ...pendingRequestOccurrenceFacts({ turnId: decision.turnId, requestCreatedAt: decision.requestCreatedAt ?? (decision.status === 'pending' ? decision.at : undefined) }) };
}
/** One thing that happened: what a lead did, a question that was settled, or something it made. */
export type MorningBriefNews = Readonly<{ key: string }> & (
    | Readonly<{ kind: 'lead'; row: Extract<Change, { recap: unknown }> }>
    | Readonly<{ kind: 'decision'; row: Extract<Change, { decision: unknown }> }>
    | Readonly<{ kind: 'result'; row: Result }>);

/** What is new, the newest first; what has no time stands last. */
export function listMorningBriefNews(brief: MorningDigestV1): readonly MorningBriefNews[] {
    return [
        ...brief.changes.map((row): MorningBriefNews => 'recap' in row
            ? { key: `lead:${row.source.sessionId}`, kind: 'lead', row }
            : { key: `decision:${pendingRequestOccurrenceKey(readMorningBriefDecisionOccurrence(undefined, row.source.sessionId, row.decision))}`, kind: 'decision', row }),
        ...brief.usefulResults.map((row): MorningBriefNews => ({ key: `result:${row.link.artifactId}:${row.link.bodyVersion}`, kind: 'result', row })),
    ].sort((left, right) => (right.row.at ?? 0) - (left.row.at ?? 0));
}

/** Leads that were read whole and had nothing to say. A lead with a gap isn't quiet: nobody knows. */
export function listQuietLeads(brief: MorningDigestV1): readonly MorningDigestV1['leads'][number]['source'][] {
    const heard = new Set([...brief.needsYou, ...brief.changes, ...brief.usefulResults, ...brief.gaps].map(row => row.source.sessionId));
    return brief.leads.map(lead => lead.source).filter(source => !heard.has(source.sessionId));
}

type Gap = MorningDigestV1['gaps'][number];
/** The read answered, with less than all of it. */
const PARTLY_READ: readonly string[] = ['partial', 'shared_projection', 'missing_time'];
export type MorningBriefGap = Readonly<{ source: Gap['source']; missing: readonly Gap['read'][]; partly: readonly Gap['read'][] }>;

/** What the brief leaves out, lead by lead. */
export function listMorningBriefGaps(brief: MorningDigestV1): readonly MorningBriefGap[] {
    const byLead = new Map<string, Readonly<{ source: Gap['source']; missing: Gap['read'][]; partly: Gap['read'][] }>>();
    for (const { source, read, reason } of brief.gaps) {
        const lead = byLead.get(source.sessionId) ?? { source, missing: [], partly: [] };
        (PARTLY_READ.includes(reason) ? lead.partly : lead.missing).push(read);
        byLead.set(source.sessionId, lead);
    }
    return [...byLead.values()];
}

/** Home shows a brief as itself on the day it was made; afterwards it is one line. */
export function isMorningBriefToday(brief: Pick<MorningDigestV1, 'at'>, now: number): boolean {
    return new Date(brief.at).toDateString() === new Date(now).toDateString();
}
