import type { WorkflowReadingBasisV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { findHomeCheckLookSet } from '@/components/workflows/checks/homeCheckLook';
import { readScriptCheck } from '@/components/workflows/checks/scriptCheck';
import { isCheckLooking, readCheckImproveInvestigation, readCheckedViewId, readViewChecks, type CheckSchedule, type CheckSide, type ViewCheckRecord } from '@/components/workflows/checks/viewCheck';
import { readListedHostedDataViewDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';

import { readExperimentAskedNumber } from './experimentStartInputs';

type Place = Readonly<{ machineId: string; directory: string }>;

/** A check that looks at the number an experiment kept, as its own saved trigger says it. */
export type ExperimentKeptCheck = Readonly<{
    automationId: string;
    triggerId: string | null;
    /** The saved View it reads; null for a script's number. */
    artifactId: string | null;
    name: string | null;
    on: boolean;
    /** Null where this list can't say it. */
    rule: Readonly<{ side: CheckSide; limit: number }> | null;
    when: CheckSchedule | null;
    /** What begins when the limit is crossed; null when it only tells. */
    next: Readonly<{ tries: number | null }> | null;
}>;

function sameNumber(a: WorkflowReadingBasisV1 | null, b: WorkflowReadingBasisV1 | null): boolean {
    return a !== null && b !== null && a.measure === b.measure && a.subject === b.subject && a.unit === b.unit;
}

/** A computer and a folder, where the saved Project names them. */
const readPlace = (project: Readonly<{ machineId?: string; directory: string }> | null | undefined): Place | null =>
    project?.machineId === undefined ? null : { machineId: project.machineId, directory: project.directory };

/** The experiment that a check of a View starts, whoever looks at the number. */
function readNext(sets: readonly WorkflowTriggerSetV1[], record: ViewCheckRecord): Readonly<{ inputs: Readonly<Record<string, unknown>>; project: Place | null }> | null {
    if (record.kind !== 'window') return null;
    if (record.looker === 'computer') {
        const improve = readCheckImproveInvestigation(record.value.investigation);
        return improve ? { inputs: improve.inputs, project: readPlace(improve.project) } : null;
    }
    const companion = findHomeCheckLookSet(sets, { automationId: record.set.automationId, triggerId: record.triggerId });
    const inputs = companion?.context?.inputs;
    return inputs && readExperimentAskedNumber(inputs) ? { inputs, project: readPlace(companion.project) } : null;
}

const readTries = ({ answer, maxTries }: Readonly<Record<string, unknown>>) => ({ tries: answer === undefined && typeof maxTries === 'number' ? maxTries : null });

/**
 * The check on what an experiment kept, read from the checks there are: one on the View it began with, one of the Project's
 * script that prints its number, or one that goes on with an experiment about the same number. One that looks comes before a paused one.
 */
export function findExperimentKeptCheck(sets: readonly WorkflowTriggerSetV1[], kept: Readonly<{
    artifactId: string | null;
    asked: WorkflowReadingBasisV1 | null;
    /** On which side it is worse again. */
    worse: CheckSide;
    /** Whether a place is the experiment's own Project, as far as both are known. */
    isSamePlace: (place: Place) => boolean;
}>): ExperimentKeptCheck | null {
    let paused: ExperimentKeptCheck | null = null;
    for (const set of sets) {
        const check = readCheck(sets, set, kept);
        if (check?.on) return check;
        paused ??= check;
    }
    return paused;
}

function readCheck(sets: readonly WorkflowTriggerSetV1[], set: WorkflowTriggerSetV1, kept: Parameters<typeof findExperimentKeptCheck>[1]): ExperimentKeptCheck | null {
    // A stopped check can leave its set behind, with nothing that looks.
    if (set.triggers.length === 0) return null;
    const base = { automationId: set.automationId, name: set.name ?? null, on: isCheckLooking(set) };
    const script = readScriptCheck(set);
    if (script) {
        const { workspace, expectedReading } = script.source;
        const { side, limit, when } = script.value;
        return sameNumber(expectedReading, kept.asked) && side === kept.worse && limit !== null && kept.isSamePlace({ machineId: workspace.machineId, directory: workspace.rootPath })
            ? { ...base, triggerId: script.triggerId, artifactId: null, rule: { side, limit }, when, next: null } : null;
    }
    const artifactId = readCheckedViewId(set);
    if (artifactId === null) return null;
    const [record] = readViewChecks([set], artifactId, readListedHostedDataViewDelivery);
    if (!record) return null;
    const next = readNext(sets, record);
    const goesOn = next !== null && sameNumber(readExperimentAskedNumber(next.inputs), kept.asked) && (next.project === null || kept.isSamePlace(next.project));
    if (artifactId !== kept.artifactId && !goesOn) return null;
    return describeViewCheck(sets, record, artifactId, kept.worse);
}

/** What a View's check says of itself; null when it looks at the other side. */
function describeViewCheck(sets: readonly WorkflowTriggerSetV1[], record: ViewCheckRecord, artifactId: string, worse: CheckSide): ExperimentKeptCheck | null {
    const value = record.kind === 'window' ? record.value : null;
    if (value && value.side !== worse) return null;
    const next = readNext(sets, record);
    return { automationId: record.set.automationId, name: record.set.name ?? null, on: isCheckLooking(record.set), triggerId: record.triggerId, artifactId,
        rule: value?.limit == null ? null : { side: value.side, limit: value.limit }, when: value?.when ?? null, next: next && readTries(next.inputs) };
}

/** The check that is already known with its limit, as the same facts. */
export function readExperimentKeptCheck(sets: readonly WorkflowTriggerSetV1[], known: Readonly<{ automationId: string; side: CheckSide; limit: number }>): ExperimentKeptCheck | null {
    const { automationId, side, limit } = known;
    const set = sets.find((candidate) => candidate.automationId === automationId);
    const artifactId = set && readCheckedViewId(set);
    const record = set && artifactId ? readViewChecks([set], artifactId, readListedHostedDataViewDelivery)[0] : undefined;
    const check = record && artifactId ? describeViewCheck(sets, record, artifactId, side) : null;
    return check && { ...check, rule: { side, limit } };
}
