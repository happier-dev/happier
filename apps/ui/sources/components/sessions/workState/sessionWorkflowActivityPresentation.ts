import {
    buildAgentActivityEntryId,
    findWorkflowPhaseForAgent,
    fromWorkflowAgentStatus,
    isInProgressAgentActivityStatus,
    SessionWorkflowActivityHeadlineV1Schema,
} from '@happier-dev/protocol';

import type {
    SessionWorkflowActivityHeadlineV1,
    SessionWorkflowAgentStatusV1,
    SessionWorkflowRunHeadlineV1,
    SessionWorkflowRunSnapshotV1,
    SessionWorkflowRunStatusV1,
    WorkflowActivityRowViewModel,
    WorkflowAgentRowViewModel,
    WorkflowPhaseRollup,
    WorkflowPhaseViewModel,
} from './sessionWorkflowActivityTypes';

const UNASSIGNED_PHASE_ID = 'unassigned';

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function emptyRollup(): WorkflowPhaseRollup {
    return {
        total: 0,
        complete: 0,
        failed: 0,
        blocked: 0,
        active: 0,
        pending: 0,
        cancelled: 0,
        unknown: 0,
    };
}

function addStatusToRollup(rollup: WorkflowPhaseRollup, status: SessionWorkflowAgentStatusV1): WorkflowPhaseRollup {
    return {
        ...rollup,
        total: rollup.total + 1,
        [status]: rollup[status] + 1,
    };
}

function comparePhases(
    a: SessionWorkflowRunSnapshotV1['phases'][number],
    b: SessionWorkflowRunSnapshotV1['phases'][number],
): number {
    const aOrder = typeof a.order === 'number' ? a.order : Number.POSITIVE_INFINITY;
    const bOrder = typeof b.order === 'number' ? b.order : Number.POSITIVE_INFINITY;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function buildAgentRow(
    snapshot: SessionWorkflowRunSnapshotV1,
    agent: SessionWorkflowRunSnapshotV1['agents'][number],
    phase?: SessionWorkflowRunSnapshotV1['phases'][number],
): WorkflowAgentRowViewModel {
    return {
        // The agent-activity entry id, from the protocol owner — never a template here. The merge in
        // `deriveAgentActivityEntries` unions the published headline with locally derived entries BY
        // ID, so a second spelling of one agent does not fail: it renders that agent twice, with
        // every schema valid and every test green. This row model reaches that merge through the
        // work-state popover, so it is one of the two ends that must agree.
        rowId: buildAgentActivityEntryId({
            kind: 'workflow_agent',
            runId: snapshot.runId,
            agentId: agent.id,
        }),
        runId: snapshot.runId,
        agentId: agent.id,
        title: agent.title,
        status: agent.status,
        ...(phase ? { phaseId: phase.id } : {}),
        ...(phase?.title ? { phaseTitle: phase.title } : {}),
        ...(agent.model ? { model: agent.model } : {}),
        ...(typeof agent.tokensUsed === 'number' ? { tokensUsed: agent.tokensUsed } : {}),
        ...(typeof agent.toolCalls === 'number' ? { toolCalls: agent.toolCalls } : {}),
        ...(typeof agent.timeUsedSeconds === 'number' ? { timeUsedSeconds: agent.timeUsedSeconds } : {}),
        ...(agent.resultPreview ? { resultPreview: agent.resultPreview } : {}),
        ...(agent.summary ? { summary: agent.summary } : {}),
        // The open target, copied only when the record proves one — the same rule the CLI's headline
        // projection applies to the same field. Minting one for an agent whose sidecar was never
        // imported would give every row inside a run panel a disclosure over an empty transcript.
        ...(agent.sidechainId ? { sidechainId: agent.sidechainId } : {}),
        // Copied only when the snapshot actually has them (D-8): an absent start must stay absent
        // rather than borrow `updatedAt`, and an absent finish must not borrow the start.
        ...(typeof agent.startedAt === 'number' ? { startedAtMs: agent.startedAt } : {}),
        ...(typeof agent.completedAt === 'number' ? { endedAtMs: agent.completedAt } : {}),
        // Evidence, not a start and not a finish: it is the only field the silence rule may read,
        // and it was the one field this projection dropped — which is why run-panel agent rows were
        // structurally incapable of ever going quiet.
        ...(typeof agent.updatedAt === 'number' ? { updatedAtMs: agent.updatedAt } : {}),
    };
}

export function readSessionWorkflowActivityHeadlineFromMetadata(metadata: unknown): SessionWorkflowActivityHeadlineV1 | null {
    if (!isRecord(metadata)) return null;
    const parsed = SessionWorkflowActivityHeadlineV1Schema.safeParse(metadata.sessionWorkflowActivityHeadlineV1);
    return parsed.success ? parsed.data : null;
}

/**
 * Which runs a session has, and in what order, is no longer decided here.
 *
 * `resolveActiveWorkflowRunHeadlines` / `resolvePrimaryWorkflowRunHeadline` /
 * `formatWorkflowAgentFraction` were the read side of the second existence model (r4.1). Existence,
 * status and ordering now come from `sync/domains/session/agentActivity`; this module keeps only
 * the snapshot-shaped presentation the durable record feeds.
 */

export function computeWorkflowPhaseRollup(agents: readonly WorkflowAgentRowViewModel[]): WorkflowPhaseRollup {
    return agents.reduce((rollup, agent) => addStatusToRollup(rollup, agent.status), emptyRollup());
}

export function groupWorkflowAgentsByPhase(snapshot: SessionWorkflowRunSnapshotV1): WorkflowPhaseViewModel[] {
    if (snapshot.phases.length === 0) return [];

    const agentsByPhase = new Map<string, WorkflowAgentRowViewModel[]>();
    for (const agent of snapshot.agents) {
        const phase = findWorkflowPhaseForAgent(snapshot.phases, agent);
        if (!phase) continue;
        let agents = agentsByPhase.get(phase.id);
        if (!agents) {
            agents = [];
            agentsByPhase.set(phase.id, agents);
        }
        agents.push(buildAgentRow(snapshot, agent, phase));
    }

    return [...snapshot.phases]
        .sort(comparePhases)
        .map((phase) => {
            const agents = agentsByPhase.get(phase.id) ?? [];
            return {
                id: phase.id,
                runId: snapshot.runId,
                ...(phase.title ? { title: phase.title } : {}),
                ...(typeof phase.order === 'number' ? { order: phase.order } : {}),
                rollup: computeWorkflowPhaseRollup(agents),
                agents,
            };
        });
}

/**
 * Whether this run's declared phase plan actually holds anything.
 *
 * A workflow declares its phases up front (a `Workflow` script's `meta.phases`), but an agent only
 * reaches a phase when something BOUND it there. On the sidecar-journal path that binding is a
 * string match between a script `label:` literal and the free-text lane an agent reports for itself,
 * and it commonly fails outright — a script that launches its agents with a computed label
 * (`agent(…, { label: l.key, phase: 'Attack' })`) yields no bindable spec at all. The plan is still
 * true; what is false is presenting it as a grouping of work when it groups none.
 *
 * So this is the one predicate both readers below share: it separates "phases were declared" from
 * "phases explain where the work is", and only the second may drive phase-shaped presentation.
 */
function hasPhasedAgents(phaseGroups: readonly WorkflowPhaseViewModel[]): boolean {
    return phaseGroups.some((phase) => phase.agents.length > 0);
}

export function buildWorkflowActivityRows(snapshot: SessionWorkflowRunSnapshotV1): WorkflowActivityRowViewModel[] {
    const phaseGroups = groupWorkflowAgentsByPhase(snapshot);
    // A plan that attributed nothing is dropped rather than drawn: rendering its headers put empty
    // phase sections above a separate `activity` bucket that held every agent in the run, which
    // reads as "these phases ran and produced nothing". The flat list is the whole of what is known.
    if (phaseGroups.length === 0 || !hasPhasedAgents(phaseGroups)) {
        // The row id is READ off the agent row rather than minted again: one id per agent, one
        // place that decides it. The phased branch below already does this, and the two templates
        // drifting apart is the same failure at a smaller radius.
        return snapshot.agents.map((agent) => {
            const row = buildAgentRow(snapshot, agent);
            return {
                kind: 'agent',
                rowId: row.rowId,
                runId: snapshot.runId,
                agent: row,
            };
        });
    }

    const rows: WorkflowActivityRowViewModel[] = [];
    const phasedAgentIds = new Set<string>();

    for (const phase of phaseGroups) {
        rows.push({
            kind: 'phaseHeader',
            rowId: `${snapshot.runId}:phase:${phase.id}`,
            runId: snapshot.runId,
            phaseId: phase.id,
            ...(phase.title ? { title: phase.title } : {}),
            ...(typeof phase.order === 'number' ? { order: phase.order } : {}),
            rollup: phase.rollup,
        });
        for (const agent of phase.agents) {
            phasedAgentIds.add(agent.agentId);
            rows.push({
                kind: 'agent',
                rowId: agent.rowId,
                runId: snapshot.runId,
                phaseId: phase.id,
                agent,
            });
        }
    }

    const unphasedAgents: WorkflowAgentRowViewModel[] = [];
    for (const agent of snapshot.agents) {
        if (phasedAgentIds.has(agent.id)) continue;
        unphasedAgents.push(buildAgentRow(snapshot, agent));
    }

    if (unphasedAgents.length > 0) {
        rows.push({
            kind: 'phaseHeader',
            rowId: `${snapshot.runId}:phase:${UNASSIGNED_PHASE_ID}`,
            runId: snapshot.runId,
            phaseId: UNASSIGNED_PHASE_ID,
            fallback: 'activity',
            rollup: computeWorkflowPhaseRollup(unphasedAgents),
        });
    }

    for (const row of unphasedAgents) {
        rows.push({
            kind: 'agent',
            rowId: row.rowId,
            runId: snapshot.runId,
            phaseId: UNASSIGNED_PHASE_ID,
            agent: row,
        });
    }

    return rows;
}

const INACTIVE_WORK_PRIORITY = 2;

function liveWorkflowAgentPriority(workflowStatus: SessionWorkflowAgentStatusV1): number {
    const status = fromWorkflowAgentStatus(workflowStatus);
    if (status === 'queued') return 1;
    return isInProgressAgentActivityStatus(status) ? 0 : INACTIVE_WORK_PRIORITY;
}

/**
 * Work in flight first, for a live panel that shows only the first rows of a long run.
 *
 * Producer order is launch order, so without this the agents still running sit below every finished
 * one. A phase moves as a whole, header included; ties keep their order.
 */
export function orderWorkflowRowsByWork(
    rows: readonly WorkflowActivityRowViewModel[],
): readonly WorkflowActivityRowViewModel[] {
    const groups: Array<{
        rank: number;
        header: WorkflowActivityRowViewModel[];
        agents: Array<{ rank: number; row: WorkflowActivityRowViewModel }>;
    }> = [];
    for (const row of rows) {
        if (row.kind === 'phaseHeader' || groups.length === 0) {
            groups.push({ rank: INACTIVE_WORK_PRIORITY, header: row.kind === 'phaseHeader' ? [row] : [], agents: [] });
        }
        if (row.kind !== 'agent') continue;
        const group = groups[groups.length - 1];
        const rank = liveWorkflowAgentPriority(row.agent.status);
        group.rank = Math.min(group.rank, rank);
        group.agents.push({ rank, row });
    }
    const byRank = (a: { rank: number }, b: { rank: number }) => a.rank - b.rank;
    return groups.sort(byRank).flatMap((group) => [
        ...group.header,
        ...group.agents.sort(byRank).map(({ row }) => row),
    ]);
}

/** Select the most relevant agents across the whole run, then render them in phase order. */
export function selectWorkflowActivityRows(
    rows: readonly WorkflowActivityRowViewModel[],
    budget: Readonly<{ rows: number } | { agents: number }>,
    priority: (status: SessionWorkflowAgentStatusV1) => number,
): Readonly<{ rows: readonly WorkflowActivityRowViewModel[]; hiddenCount: number }> {
    const agents = rows.filter((row) => row.kind === 'agent');
    const limit = 'rows' in budget ? budget.rows : budget.agents;
    const total = 'rows' in budget ? rows.length : agents.length;
    if (total <= limit) return { rows, hiddenCount: 0 };

    const selectedAgents = new Set<(typeof agents)[number]>();
    const selectedPhases = new Set<string>();
    let used = 0;
    for (const row of agents.sort((a, b) => priority(a.agent.status) - priority(b.agent.status))) {
        const needsHeader = row.phaseId !== undefined && !selectedPhases.has(row.phaseId);
        const cost = 'rows' in budget && needsHeader ? 2 : 1;
        if (used + cost > limit) break;
        selectedAgents.add(row);
        if (row.phaseId !== undefined) selectedPhases.add(row.phaseId);
        used += cost;
    }

    // The live view pages through declared empty phases once every agent fits. The transcript
    // already hides empty headers while only a selection of its agents is visible.
    const canShowEmptyPhases = 'rows' in budget && selectedAgents.size === agents.length;
    const visibleRows = rows.filter((row) => {
        if (row.kind === 'agent') return selectedAgents.has(row);
        if (selectedPhases.has(row.phaseId)) return true;
        if (!canShowEmptyPhases || used === limit) return false;
        used += 1;
        return true;
    });

    return { rows: visibleRows, hiddenCount: total - used };
}

export function selectLiveWorkflowActivityRows(rows: readonly WorkflowActivityRowViewModel[], rowLimit: number) {
    return selectWorkflowActivityRows(rows, { rows: rowLimit }, liveWorkflowAgentPriority);
}

/**
 * Progress meter tone for `MeterBar`: success/warning/danger/neutral from a run-level rollup.
 *
 * Not a status->tone owner and not a candidate to be folded into one: its input is an aggregate of
 * agent counts, not a status, and its output is `MeterBar`'s own variant set. A run whose agents
 * are all still working has no status of its own to map — it has a bar to fill.
 */
export function resolveWorkflowMeterTone(rollup: WorkflowPhaseRollup): 'success' | 'warning' | 'danger' | 'neutral' {
    if (rollup.failed > 0) return 'danger';
    if (rollup.blocked > 0) return 'warning';
    if (rollup.total > 0 && rollup.complete === rollup.total) return 'success';
    if (rollup.active > 0) return 'success';
    return 'neutral';
}

/** Completed-over-total fraction in 0..1 for the progress meter; 0 when there are no agents. */
export function resolveWorkflowProgressFraction(run: Pick<SessionWorkflowRunHeadlineV1, 'completedAgents' | 'totalAgents'>): number {
    if (run.totalAgents <= 0) return 0;
    return Math.min(1, Math.max(0, run.completedAgents / run.totalAgents));
}

/**
 * Every agent of a loaded run as the shared row model, phases ignored.
 *
 * The flat view of the one projection `buildWorkflowActivityRows` groups: same rows, same ids, same
 * fields. It is exported because a surface that draws this run as a panel must also resolve an open
 * target per agent, and asking that question of a second, locally rebuilt agent shape is how the
 * panel and the roster would come to disagree about which agent has a transcript.
 */
export function buildWorkflowAgentRows(snapshot: SessionWorkflowRunSnapshotV1): readonly WorkflowAgentRowViewModel[] {
    return snapshot.agents.map((agent) => buildAgentRow(snapshot, agent));
}

/** Rollup over all agents in a loaded run snapshot (run-level counts derived from agent rows). */
export function computeWorkflowRunRollup(snapshot: SessionWorkflowRunSnapshotV1): WorkflowPhaseRollup {
    return computeWorkflowPhaseRollup(buildWorkflowAgentRows(snapshot));
}

/**
 * Resolve the active phase position for a loaded run: the first phase (in order) that still has a
 * non-complete agent. `index` is 1-based for display.
 *
 * Returns `null` when there are no phases, and equally when the declared phases hold no agents at
 * all: the last-phase fallback below is only defensible as "every phase finished", and applied to an
 * empty plan it turns absent evidence into a position — which is how a card came to announce
 * `Phase 2 of 2` above two phase headings that contained nothing.
 */
export function resolveActiveWorkflowPhasePosition(snapshot: SessionWorkflowRunSnapshotV1): Readonly<{
    index: number;
    total: number;
    title?: string;
}> | null {
    const phases = groupWorkflowAgentsByPhase(snapshot);
    if (phases.length === 0 || !hasPhasedAgents(phases)) return null;
    const activeIndex = phases.findIndex((phase) => phase.rollup.active > 0 || phase.rollup.blocked > 0 || phase.rollup.pending > 0);
    const resolvedIndex = activeIndex >= 0 ? activeIndex : phases.length - 1;
    const phase = phases[resolvedIndex];
    return {
        index: resolvedIndex + 1,
        total: phases.length,
        ...(phase?.title ? { title: phase.title } : {}),
    };
}
