import { normalizeBrowserAutomationLocator } from '@happier-dev/protocol/browser/automation/locators';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    readWorkflowLocatorRepairTargetV1,
    type WorkflowLocatorRepairResultV1,
} from '@happier-dev/protocol/workflows/workflowLocatorRepairV1';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

export type WorkflowLocator = NonNullable<ReturnType<typeof readWorkflowLocatorRepairTargetV1>>['locator'];
type Repair = WorkflowLocatorRepairResultV1['repairs'][number];
type VerifiedRepair = Extract<Repair, { kind: 'verified' }>;

/** One control a test couldn't find, with every loaded stop of this Run that looked for the same one. */
export type WorkflowMissingControl = Readonly<{
    locator: WorkflowLocator;
    ambiguous: boolean;
    /** The stops one decision covers, the open one first. */
    occurrences: readonly string[];
    /** How many tests they stopped (a test's data rows count apart). */
    testCount: number;
    allFailedPagesLoaded: boolean;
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
    allFailedPagesLoaded?: boolean;
}>): WorkflowMissingControl | null {
    const read = (row: WorkflowRunInvocationIndexV1) => {
        const progress = input.progressById.get(row.id);
        if (row.lifecycle !== 'failed' || progress === undefined) return null;
        const target = readWorkflowLocatorRepairTargetV1(input.definition, input.children, progress.invocationPath, progress.reason?.code);
        return target === null ? null : { row, progress, locator: target.locator };
    };
    const selectedRow = input.invocations.find((row) => row.id === input.selectedInvocationId);
    const selected = selectedRow === undefined ? null : read(selectedRow);
    if (selected === null) return null;
    // A retried step leaves one failed row per attempt; the last one is where the test stopped.
    const byPlace = new Map([[JSON.stringify(selected.progress.invocationPath), selected]]);
    for (const row of input.invocations) {
        const stop = read(row);
        if (stop === null || !sameStrictJsonValue(stop.locator, selected.locator)) continue;
        const place = JSON.stringify(stop.progress.invocationPath);
        const known = byPlace.get(place);
        if (known === undefined || (known !== selected && BigInt(known.row.attempt) < BigInt(row.attempt))) byPlace.set(place, stop);
    }
    const stops = [...byPlace.values()];
    const tests = new Set(stops.map(({ progress }) => {
        const scope = progress.invocationPath.scope;
        return JSON.stringify(scope.slice(0, scope.map((marker) => marker.kind).lastIndexOf('workflow') + 1));
    }));
    return { locator: selected.locator, ambiguous: selected.progress.reason?.code === 'selector_ambiguous',
        occurrences: stops.map((stop) => stop.row.id), testCount: tests.size,
        allFailedPagesLoaded: input.allFailedPagesLoaded === true };
}

export type WorkflowControlKind = 'button' | 'link' | 'field' | 'checkbox' | 'choice' | 'list' | 'tab' | 'heading' | 'menuItem'
    | 'picture' | 'text' | 'testId' | 'selector' | 'other';

const ROLE_KINDS: Readonly<Record<string, WorkflowControlKind>> = {
    button: 'button', link: 'link', textbox: 'field', searchbox: 'field', spinbutton: 'field', checkbox: 'checkbox', switch: 'checkbox',
    radio: 'choice', option: 'choice', combobox: 'list', listbox: 'list', tab: 'tab', heading: 'heading',
    menuitem: 'menuItem', menuitemcheckbox: 'menuItem', menuitemradio: 'menuItem', img: 'picture',
};

/** A control as a person knows it. `name` is null when the step points at it only by something in the page's code. */
export type WorkflowControlWords = Readonly<{ kind: WorkflowControlKind; name: string | null; context: string | null; raw: string }>;

export function describeWorkflowLocator(locator: WorkflowLocator): WorkflowControlWords {
    const raw = typeof locator === 'string' ? locator : JSON.stringify(locator);
    const parsed = normalizeBrowserAutomationLocator({ locator: locator as JsonValue });
    switch (parsed?.strategy) {
        case 'role': return { kind: ROLE_KINDS[parsed.role] ?? 'other', name: parsed.name?.trim() || null, context: parsed.context?.trim() || null, raw };
        case 'text': return { kind: 'text', name: parsed.text, context: null, raw };
        case 'testid': return { kind: 'testId', name: null, context: null, raw: parsed.testId };
        case 'css': case 'read-only': return { kind: 'selector', name: null, context: null, raw: parsed.selector };
        default: return { kind: 'other', name: null, context: null, raw };
    }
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

/** A repair needs a Run that is over and tests somebody saved; the executor refuses every other one. */
export function workflowRunCanBeRepaired(run: Pick<WorkflowRunSummaryV1, 'state' | 'workflowCustodyState'>,
    definition: Pick<WorkflowDefinitionV1, 'purpose'>, sourceKind: string): boolean {
    return run.state === 'failed' && run.workflowCustodyState === 'settled'
        && (definition.purpose === 'test' || definition.purpose === 'suite')
        && (sourceKind === 'repo' || sourceKind === 'saved' || sourceKind === 'automation');
}
