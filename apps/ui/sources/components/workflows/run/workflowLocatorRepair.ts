import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isWorkflowLocatorRepairSourceEligible, type WorkflowRunAcceptedContextV1 } from '@happier-dev/protocol/workflows/actionsV1';
import {
    readWorkflowLocatorRepairTargetV1,
    type WorkflowLocatorRepairResultV1,
} from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createWorkflowEnclosingSuiteTestLocatorV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { resolveWorkflowFlowScopedNodeId } from '@happier-dev/protocol/workflows/workMapProjectionV1';

import { createWorkflowSuiteSizeLabelReader } from '@/sync/domains/workflows/workflowSuiteTestGroups';
import { t } from '@/text';

import { formatWorkflowOccurrenceLabel, type WorkflowInvocationStructureEntry } from './workflowInvocationStructure';

export type WorkflowLocator = NonNullable<ReturnType<typeof readWorkflowLocatorRepairTargetV1>>['locator'];
type Repair = WorkflowLocatorRepairResultV1['repairs'][number];
type VerifiedRepair = Extract<Repair, { kind: 'verified' }>;

/**
 * The test a stop is in, as the Run's own list calls it. In a suite that is the suite's test, also when the step is in
 * something that test calls; each data row is its own. `definitionRef` and `leafId`: the saved step a repair writes.
 */
export type WorkflowStoppedTest = Readonly<{ key: string; definitionRef: string | null; leafId: string; name: string;
    /** False outside a suite and in its shared setup: accepting then runs more again than this test. */
    runsAlone: boolean }>;
/** How much of the Run's failed steps this page holds. `unreadable`: a page of them was asked for and didn't come. */
export type WorkflowFailedStepsRead = 'all' | 'more' | 'loading' | 'unreadable';

/** One control a test couldn't find, with every loaded stop of this Run that looked for the same one. */
export type WorkflowMissingControl = Readonly<{
    locator: WorkflowLocator;
    ambiguous: boolean;
    /** What the open step is called on this page: the words for a control the test knows only by the page's code. */
    stepName: string | null;
    /** The stops one decision covers, the open one first. */
    occurrences: readonly string[];
    /** How many tests they stopped (a test's data rows count apart). */
    testCount: number;
    /** The test of every loaded stop at this control, earlier attempts too. */
    tests: ReadonlyMap<string, WorkflowStoppedTest>;
    read: WorkflowFailedStepsRead;
}>;

/**
 * The missing control behind an open failed step, or null when that step stopped for another reason. The Protocol
 * decides which steps a repair can change; this only gathers the stops that share the control.
 */
export function readWorkflowMissingControl(input: Readonly<{
    definition: WorkflowDefinitionV1;
    children: Readonly<Record<string, WorkflowDefinitionV1>>;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    progressById: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
    selectedInvocationId: string;
    read: WorkflowFailedStepsRead;
    /** The names on this Run's page: its own, and the ones its map gives the tests it calls. */
    names: Readonly<{ run: string; nodesById?: ReadonlyMap<string, Readonly<{ label: string }>>;
        /** What the list calls each data row, by the invocation in it. */
        structure?: ReadonlyMap<string, Pick<WorkflowInvocationStructureEntry, 'occurrence'>> }>;
}>): WorkflowMissingControl | null {
    const read = (row: WorkflowRunInvocationIndexV1) => {
        const progress = input.progressById.get(row.id);
        if (row.lifecycle !== 'failed' || progress === undefined) return null;
        const target = readWorkflowLocatorRepairTargetV1(input.definition, input.children, progress.invocationPath, progress.reason?.code);
        return target === null ? null : { row, progress, target, locator: target.locator };
    };
    const selectedRow = input.invocations.find((row) => row.id === input.selectedInvocationId);
    const selected = selectedRow === undefined ? null : read(selectedRow);
    if (selected === null) return null;
    const locateSuiteTest = input.definition.purpose === 'suite' ? createWorkflowEnclosingSuiteTestLocatorV1(input.definition) : null;
    const sizeLabelOf = locateSuiteTest ? createWorkflowSuiteSizeLabelReader(input.definition) : undefined;
    const testOf = ({ row, progress, target }: NonNullable<ReturnType<typeof read>>): WorkflowStoppedTest => {
        const step = { definitionRef: target.definitionRef, leafId: target.leafId };
        const test = locateSuiteTest?.(progress.invocationPath);
        if (test !== undefined) {
            const label = input.names.nodesById?.get(test.blockId)?.label ?? t('workflows.page.blocks.menuRun');
            const dataRows = test.scope.filter((marker) => marker.kind === 'iteration');
            const dataRow = dataRows.at(-1);
            const rowName = dataRow === undefined ? null
                : sizeLabelOf?.(dataRows) ?? formatWorkflowOccurrenceLabel(input.names.structure?.get(row.id)?.occurrence.slice(0, test.scope.length) ?? [], null, 'repetition')
                    ?? t('workflowSuites.row', { number: dataRow.index + 1 });
            return { ...step, key: JSON.stringify(test), name: rowName === null ? label : `${label} · ${rowName}`, runsAlone: true };
        }
        const calls = progress.invocationPath.scope.flatMap((marker) => marker.kind === 'workflow' ? [marker.blockId] : []);
        const call = calls.pop();
        const name = call === undefined ? input.names.run
            : input.names.nodesById?.get(resolveWorkflowFlowScopedNodeId(call, calls))?.label ?? t('workflows.page.blocks.menuRun');
        return { ...step, key: JSON.stringify([target.definitionRef, name]), name, runsAlone: false };
    };
    // A retried step leaves one failed row per attempt; the last one is where the test stopped.
    const byPlace = new Map([[JSON.stringify(selected.progress.invocationPath), selected]]);
    const testsByStop = new Map([[selected.row.id, testOf(selected)]]);
    for (const row of input.invocations) {
        const stop = read(row);
        if (stop === null || !sameStrictJsonValue(stop.locator, selected.locator)) continue;
        testsByStop.set(row.id, testOf(stop));
        const place = JSON.stringify(stop.progress.invocationPath);
        const known = byPlace.get(place);
        if (known === undefined || (known !== selected && BigInt(known.row.attempt) < BigInt(row.attempt))) byPlace.set(place, stop);
    }
    const stops = [...byPlace.values()];
    const { blockId, scope } = selected.progress.invocationPath;
    const stepNode = resolveWorkflowFlowScopedNodeId(blockId, scope.flatMap((marker) => marker.kind === 'workflow' ? [marker.blockId] : []));
    return { locator: selected.locator, stepName: input.names.nodesById?.get(stepNode)?.label ?? null, ambiguous: selected.progress.reason?.code === 'selector_ambiguous',
        occurrences: stops.map((stop) => stop.row.id), testCount: new Set(stops.map((stop) => testsByStop.get(stop.row.id)!.key)).size,
        tests: testsByStop, read: input.read };
}

export type WorkflowLocatorProposal = Readonly<{ locator: WorkflowLocator; reason: string; stops: number }>;

/** What a finished search says about one missing control. */
export type WorkflowLocatorFindings = Readonly<{
    /** Each different replacement once: the same button can have a different new name on two pages. */
    proposals: readonly WorkflowLocatorProposal[];
    /** The stops accepting covers: read from the stored search, so every device names the same ones. */
    accepted: readonly string[];
    /** Stops of this control the search has no replacement for. */
    unresolved: readonly Extract<Repair, { kind: 'no_repair' }>[];
}>;

export function readWorkflowLocatorFindings(input: Readonly<{
    result: WorkflowLocatorRepairResultV1;
    targets: readonly Readonly<{ occurrence: string; oldLocator: WorkflowLocator }>[];
    locator: WorkflowLocator;
}>): WorkflowLocatorFindings {
    const same = new Set(input.targets.filter((target) => sameStrictJsonValue(target.oldLocator, input.locator)).map((target) => target.occurrence));
    const repairs = input.result.repairs.filter((repair) => same.has(repair.occurrence));
    const verified = repairs.filter((repair): repair is VerifiedRepair => repair.kind === 'verified');
    const proposals: WorkflowLocatorProposal[] = [];
    for (const repair of verified) {
        const index = proposals.findIndex((proposal) => sameStrictJsonValue(proposal.locator, repair.locator));
        if (index < 0) proposals.push({ locator: repair.locator, reason: repair.reason, stops: 1 });
        else proposals[index] = { ...proposals[index]!, stops: proposals[index]!.stops + 1 };
    }
    return { proposals, accepted: verified.map((repair) => repair.occurrence),
        unresolved: repairs.filter((repair) => repair.kind === 'no_repair') };
}

/** What accepting does, by test: which ones it changes, and which stay out and why. */
export type WorkflowLocatorRepairScope = Readonly<{
    changed: readonly WorkflowStoppedTest[];
    /** How many tests the new Run runs: the changed ones, or null when it runs all the first one did. */
    runsAgain: number | null;
    /** Accepted stops whose test this page can't name (yet). Nobody is asked for a yes to those. */
    unnamed: boolean;
    /** `answer` is null for a stop the search never looked at. */
    leftOut: readonly Readonly<{ tests: readonly WorkflowStoppedTest[]; answer: Extract<Repair, { kind: 'no_repair' }> | null }>[];
    /** A changed test that also stops at another step nothing was found for. */
    alsoStopsElsewhere: boolean;
}>;

export function readWorkflowLocatorRepairScope(control: WorkflowMissingControl, findings: WorkflowLocatorFindings): WorkflowLocatorRepairScope {
    const accepted = findings.accepted.map((occurrence) => control.tests.get(occurrence));
    const named = accepted.filter((test): test is WorkflowStoppedTest => test !== undefined);
    // A repair writes the step once, for every place the test ran it.
    const step = (test: WorkflowStoppedTest) => JSON.stringify([test.definitionRef, test.leafId]);
    const written = new Set(named.map(step));
    const changed = new Map(named.map((test) => [test.key, test]));
    const acceptedCount = changed.size;
    const answers = new Map(findings.unresolved.map((answer) => [answer.occurrence, answer]));
    const occurrences = new Set([...control.occurrences, ...answers.keys()]);
    for (const occurrence of occurrences) {
        const test = control.tests.get(occurrence);
        if (test && written.has(step(test)) && !changed.has(test.key)) changed.set(test.key, test);
    }
    const groups = new Map<string, { tests: Map<string, WorkflowStoppedTest>; answer: WorkflowLocatorRepairScope['leftOut'][number]['answer'] }>();
    let alsoStopsElsewhere = false;
    for (const occurrence of occurrences) {
        const test = control.tests.get(occurrence);
        if (test === undefined || written.has(step(test))) continue;
        if (changed.has(test.key)) { alsoStopsElsewhere = true; continue; }
        const answer = answers.get(occurrence) ?? null;
        const reason = JSON.stringify(answer && { ...answer, occurrence: null, oldLocator: null });
        const group = groups.get(reason) ?? { tests: new Map(), answer };
        group.tests.set(test.key, test);
        groups.set(reason, group);
    }
    const unnamed = named.length < accepted.length;
    return { changed: [...changed.values()], runsAgain: !unnamed && named.every((test) => test.runsAlone) ? acceptedCount : null, unnamed, alsoStopsElsewhere,
        leftOut: [...groups.values()].map(({ tests, answer }) => ({ tests: [...tests.values()], answer })) };
}

/** A repair needs a Run that is over and tests somebody saved; the executor refuses every other one. */
export function workflowRunCanBeRepaired(run: Pick<WorkflowRunSummaryV1, 'state' | 'workflowCustodyState'>,
    definition: Pick<WorkflowDefinitionV1, 'purpose'>, source: WorkflowRunAcceptedContextV1['source'], seeded: boolean): boolean {
    return run.state === 'failed' && run.workflowCustodyState === 'settled'
        && (definition.purpose === 'test' || definition.purpose === 'suite')
        && isWorkflowLocatorRepairSourceEligible(source, seeded);
}
