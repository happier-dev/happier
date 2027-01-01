import type {
    HappierWorkTimelineActor,
    HappierWorkTimelineBranch,
    HappierWorkTimelineEvent,
    HappierWorkTimelineInput,
} from '@happier-dev/plugin-ui/presentation';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { SessionWorkTimelineLocatorV1, SessionWorkTimelinePageV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import { readSessionTurnHaltCause } from '../presentation/sessionRuntimeIssuePresentation';
import type { SessionWorkTimelineHistory } from '@/sync/domains/session/listing/workTimelineHistory';
import type { WorkItem, WorkProjection } from './workProjection';

type Delivered = Extract<SessionWorkTimelinePageV1['exchanges'][number], { kind: 'delivered' }>;

type TimelineWork = Pick<WorkItem, 'key' | 'kind' | 'agentId' | 'timelineStarterKey' | 'timelineStartedAtMs' | 'timelineReturn' | 'timelineEndedAtMs'>
    & { title: string | null };

function toBranch(item: TimelineWork): HappierWorkTimelineBranch {
    return {
        key: item.key,
        title: item.title,
        agentId: item.kind === 'background_run' ? item.agentId : null,
        starterKey: item.timelineStarterKey ?? null,
        startedAtMs: item.timelineStartedAtMs ?? null,
        end: item.timelineReturn ? { kind: 'returned', ...item.timelineReturn }
            : item.timelineEndedAtMs === undefined ? { kind: 'ongoing' }
                : { kind: 'ended', atMs: item.timelineEndedAtMs },
    };
}

const sessionKey = (id: string) => `session:${id}`;

function readWorkTimelineWorkflowReturns(history: SessionWorkTimelineHistory | null) {
    return new Map<string, NonNullable<SessionWorkTimelinePageV1['workflowReturns']>[number]>(history?.kind === 'ready'
        ? history.pages.flatMap(page => (page.workflowReturns ?? []).map(row => [`run:${row.runId}`, row] as const)) : []);
}

/** Nobody recorded who began a Session that was put under a lead later; who it stands under is known. */
const standsUnder = (item: WorkItem | undefined, lead: HappierWorkTimelineActor) => item ? { underKey: item.parentKey ?? lead.key } : undefined;

export function projectSessionWorkTimeline(input: Readonly<{
    active: boolean;
    lead: HappierWorkTimelineActor;
    projection: WorkProjection;
    history: SessionWorkTimelineHistory | null;
}>): (HappierWorkTimelineInput<SessionWorkTimelineLocatorV1> & Readonly<{
    workflowReturns?: ReturnType<typeof readWorkTimelineWorkflowReturns>;
}>) | null {
    if (!input.active) return null;
    const { lead, projection, history } = input;
    if (history === null || history.kind === 'unavailable') return null;
    const workflowReturns = readWorkTimelineWorkflowReturns(history);
    const workflows = new Map<string, TimelineWork>(projection.workflows.map(work => [work.key, work]));
    for (const [key, row] of workflowReturns) {
        workflows.set(key, {
            key, kind: 'workflow_run', agentId: null, title: workflows.get(key)?.title ?? null,
            timelineStarterKey: sessionKey(row.starterSessionId), timelineStartedAtMs: row.startedAt,
            timelineReturn: { atMs: row.observedAt, recipientKey: sessionKey(row.recipientSessionId) },
        });
    }
    const nonSessions = [...workflows.values(), ...projection.backgroundRuns, ...projection.agents].map(toBranch);
    if (history.kind === 'older_home') {
        return { lead, branches: [...[...projection.sessions, ...projection.archivedSessions].map(item => ({ ...toBranch(item), ...standsUnder(item, lead) })), ...nonSessions], events: [] };
    }

    const sessionWork = new Map([...projection.sessions, ...projection.archivedSessions].map(item => [item.key, item]));
    const returned = new Map<string, Delivered>();
    const notices: Delivered[] = [];
    const events: HappierWorkTimelineEvent<SessionWorkTimelineLocatorV1>[] = [];
    const firstTurnAtBySession = new Map<string, number>();
    for (const member of history.pages.flatMap(page => page.members)) {
        for (const turn of member.turns) {
            firstTurnAtBySession.set(member.sessionId, Math.min(turn.startedAt, firstTurnAtBySession.get(member.sessionId) ?? Infinity));
        }
    }
    for (const [pageIndex, page] of history.pages.entries()) {
        for (const [index, exchange] of page.exchanges.entries()) {
            if (exchange.kind === 'withheld') {
                events.push({ kind: 'exchange', key: `withheld:${pageIndex}:${index}`, atMs: null,
                    senderKey: '', recipientKey: sessionKey(exchange.sessionId), open: null });
                continue;
            }
            if (exchange.notice) {
                notices.push(exchange);
                continue;
            }
            if (exchange.returned && (returned.get(exchange.senderSessionId)?.observedAt ?? -Infinity) < exchange.observedAt) {
                returned.set(exchange.senderSessionId, exchange);
            }
            const { messageKind } = exchange;
            events.push({ kind: 'exchange', key: `exchange:${exchange.recipient.messageId}`, atMs: exchange.observedAt,
                senderKey: sessionKey(exchange.senderSessionId), recipientKey: sessionKey(exchange.recipient.sessionId), open: exchange.recipient,
                ...(messageKind ? { messageKind } : {}) });
        }
        for (const personInput of page.personInputs) {
            // The words a Session began with are its start, already told; later ones are a person stepping in.
            const firstTurnAt = firstTurnAtBySession.get(personInput.locator.sessionId);
            if (firstTurnAt !== undefined && personInput.at <= firstTurnAt) continue;
            events.push({ kind: 'person_step', key: `person:${personInput.locator.messageId}`, atMs: personInput.at,
                branchKey: sessionKey(personInput.locator.sessionId), step: 'input' });
        }
    }
    const branches: HappierWorkTimelineBranch[] = [];
    let historicalLead = lead;
    for (const member of history.pages.flatMap(page => page.members)) {
        const key = sessionKey(member.sessionId);
        const turns = [...member.turns].sort((a, b) => a.startedAt - b.startedAt);
        const firstAgent = turns.find(turn => turn.agentId !== null)?.agentId ?? null;
        let lastAgent = firstAgent;
        for (const [index, turn] of turns.entries()) {
            // A Home that doesn't say why a turn failed gets no cause made up for it.
            if (turn.endedAt !== null && (turn.status === 'cancelled' || turn.status === 'failed' && turn.lastRuntimeIssue)) {
                events.push({ kind: 'interruption', key: `halt:${key}:${turn.turnId}`, atMs: turn.endedAt, branchKey: key,
                    cause: turn.lastRuntimeIssue ? readSessionTurnHaltCause(turn.lastRuntimeIssue) : 'stopped' });
                const next = turns[index + 1];
                if (next) events.push({ kind: 'resumed', key: `resumed:${key}:${next.turnId}`, atMs: next.startedAt, branchKey: key });
            }
            if (!turn.agentId || (lastAgent && areSameAgentRoutingIdentityV1(lastAgent, turn.agentId))) continue;
            lastAgent = turn.agentId;
            events.push({ kind: 'agent_changed', key: `agent:${key}:${turn.turnId}`, atMs: turn.startedAt,
                branchKey: key, agentId: turn.agentId, modelId: null });
        }
        let previousModel: typeof member.models[number] | undefined;
        for (const model of member.models) {
            if (previousModel && areSameAgentRoutingIdentityV1(previousModel.agentId, model.agentId)
                && previousModel.modelId !== model.modelId) {
                events.push({ kind: 'agent_changed', key: `model:${key}:${model.observedAt}`, atMs: model.observedAt,
                    branchKey: key, agentId: model.agentId, modelId: model.modelId });
            }
            previousModel = model;
        }
        if (key === lead.key) {
            historicalLead = { ...lead, agentId: firstAgent, startedAtMs: member.startedAt };
            continue;
        }
        const reply = returned.get(member.sessionId);
        branches.push({
            key, title: sessionWork.get(key)?.title ?? null, agentId: firstAgent, startedAtMs: member.startedAt,
            ...(member.starterSessionId === null ? { starterKey: null, ...standsUnder(sessionWork.get(key), lead) } : { starterKey: sessionKey(member.starterSessionId) }),
            end: reply ? { kind: 'returned', atMs: reply.observedAt, recipientKey: sessionKey(reply.recipient.sessionId),
                ...(reply.messageKind ? { messageKind: reply.messageKind } : {}) }
                : member.endedAt !== null ? { kind: 'ended', atMs: member.endedAt } : { kind: 'ongoing' },
        });
    }
    for (const { notice, observedAt, recipient, senderSessionId } of notices) {
        const branchKey = sessionKey(senderSessionId);
        // The notice covers both; what its line stood still for before it was sent says which.
        const halt = events.flatMap(event => event.kind === 'interruption' && event.branchKey === branchKey && event.atMs !== null && event.atMs <= observedAt ? [event] : [])
            .sort((a, b) => b.atMs! - a.atMs!)[0];
        events.push({ kind: 'notice', key: `notice:${recipient.messageId}`, atMs: observedAt, branchKey, recipientKey: sessionKey(recipient.sessionId), open: recipient,
            about: notice === 'helper_quiet' ? 'quiet' : halt?.cause === 'stopped' ? 'stopped' : 'no_result' });
    }
    // Turns, exchanges and births say nothing of a Session that was put under this lead and never worked. It is still one of the helpers.
    const told = new Set([lead.key, ...branches.map(({ key }) => key)]);
    branches.push(...projection.sessions.filter(({ key }) => !told.has(key)).map(item => ({ ...toBranch(item), ...standsUnder(item, lead), agentId: item.agentId })));
    // The line that comes back already tells its last reply.
    const replies = new Set([...returned.values()].map(reply => `exchange:${reply.recipient.messageId}`));
    return { lead: historicalLead, workflowReturns, branches: [...branches, ...nonSessions], events: events.filter(({ key }) => !replies.has(key)) };
}
