import * as React from 'react';
import { matchReviewEngineInventoryIdV1, selectReviewEngineProfileRowV1, type ReviewEngineInventory, type ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';
import { pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { decidePickedReviewToolWritesV1, resolveExecutionRunImplicitRoleIdV1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { compileReviewTryItStep, isReviewTryItStep, withoutReviewTesterTargets, type ReviewDraftStep } from '@/components/reviews/start/reviewTryItDraft';
import type { RoleRailItem } from '@/components/roles/rail/rolesRailTypes';
import { joinList } from '@/utils/text/joinList';
import { readInitialDetachedReviewEngineRunSelectionV1 } from '@happier-dev/protocol/actions/executor/review/engineRunSelection';
import { readBackgroundRunAgentTargetV1 } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { readBackgroundRunSignInNeedsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import {
    ReviewEngineReviewerSelectionV1Schema,
    ReviewReviewerSelectionV1Schema,
    requiresReviewWorkflowCompositionV1,
    reviewReviewerIdForSelectionV1,
    type ReviewEngineReviewerSelectionV1,
    type ReviewReviewerSelectionInputV1,
    type ReviewReviewerSelectionV1,
} from '@happier-dev/protocol/reviews/reviewStart';

const configurationKeys = Object.keys(ReviewEngineReviewerSelectionV1Schema.shape)
    .filter(key => key !== 'kind' && key !== 'engineId');

/** Drafts may be incomplete; the Action schema still owns final admission. */
export function readReviewLauncherReviewers(input: Record<string, unknown>): ReviewReviewerSelectionV1[] {
    return Array.isArray(input.reviewers) ? input.reviewers.flatMap(value => {
        const parsed = ReviewReviewerSelectionV1Schema.safeParse(value);
        return parsed.success ? [parsed.data] : [];
    }) : [];
}

export function readReviewLauncherEngineIds(input: Record<string, unknown>): string[] {
    return readReviewLauncherReviewers(input).flatMap(reviewer => reviewer.kind === 'engine' ? [reviewer.engineId] : []);
}

/** The engine's own login must not inherit the attached Session's model or account. */
export const reviewLauncherMachineLogin = { modelSelection: null, connectedServices: null } as const;

export function selectReviewLauncherEngines(input: Record<string, unknown>, engineIds: readonly string[],
    choices: readonly ExecutionRunLauncherBackendChoice[]): Record<string, unknown> {
    const reviewers = readReviewLauncherReviewers(input);
    const selected = new Set(engineIds);
    const kept = reviewers.filter(reviewer => reviewer.kind !== 'engine' || selected.has(reviewer.engineId));
    const existing = new Set(reviewers.flatMap(reviewer => reviewer.kind === 'engine' ? [reviewer.engineId] : []));
    const added: ReviewReviewerSelectionV1[] = engineIds.filter(engineId => !existing.has(engineId)).map(engineId => {
        const choice = choices.find(candidate => (candidate.reviewEngineId ?? candidate.backendId) === engineId);
        return { kind: 'engine', engineId, ...(choice?.reviewInventoryItem?.runnerAgents?.length ? reviewLauncherMachineLogin : {}) };
    });
    return added.length === 0 && kept.length === reviewers.length ? input
        : synchronizeReviewLauncherSteps({ ...input, reviewers: [...kept, ...added] });
}

/** Native refusals address the original roster position, including repeated engine selections. */
export function selectReviewLauncherRetryReviewers(input: Record<string, unknown>, reviewerIds: readonly string[]): Record<string, unknown> {
    const selected = new Set(reviewerIds);
    return { ...input, reviewers: readReviewLauncherReviewers(input).filter((reviewer, index) =>
        reviewer.kind === 'engine' && selected.has(reviewReviewerIdForSelectionV1(index))) };
}

function soleEngine(input: Record<string, unknown>): ReviewEngineReviewerSelectionV1 | null {
    const engines = readReviewLauncherReviewers(input).filter(reviewer => reviewer.kind === 'engine');
    return engines.length === 1 ? engines[0]! : null;
}

/** Existing scalar controls edit the sole engine, while the stored roster retains every selection. */
export function reviewLauncherEngineConfiguration(input: Record<string, unknown>): Record<string, unknown> {
    const engine = soleEngine(input);
    if (!engine) return input;
    const { kind: _kind, engineId: _engineId, ...configuration } = engine;
    return { ...input, ...configuration };
}

export function updateReviewLauncherEngineConfiguration(
    input: Record<string, unknown>,
    update: React.SetStateAction<Record<string, unknown>>,
): Record<string, unknown> {
    const projected = reviewLauncherEngineConfiguration(input);
    const next = typeof update === 'function' ? update(projected) : update;
    if (next === projected) return input;
    const engine = soleEngine(input);
    if (!engine) return next;
    const reviewers = readReviewLauncherReviewers(next);
    const target = soleEngine(next) ?? engine;
    const updated = { ...next };
    const configuration: Record<string, unknown> = { ...target };
    for (const key of configurationKeys) {
        if (Object.is(projected[key], next[key])) continue;
        if (next[key] === undefined) delete configuration[key];
        else configuration[key] = next[key];
        delete updated[key];
    }
    // Unchanged projected values belong only to the engine that supplied them.
    for (const key of configurationKeys) {
        if (!Object.hasOwn(input, key)) delete updated[key];
    }
    updated.reviewers = reviewers.map(reviewer => reviewer.kind === 'engine' && reviewer.engineId === target.engineId
        ? configuration : reviewer);
    return synchronizeReviewLauncherSteps(updated);
}

export function useReviewLauncherEngineConfiguration(input: Record<string, unknown>,
    setInput: React.Dispatch<React.SetStateAction<Record<string, unknown>>>, enabled: boolean) {
    const actionInput = React.useMemo(() => enabled ? reviewLauncherEngineConfiguration(input) : input, [enabled, input]);
    const setActionInput = React.useCallback<React.Dispatch<React.SetStateAction<Record<string, unknown>>>>(update => {
        setInput(previous => enabled ? updateReviewLauncherEngineConfiguration(previous, update)
            : typeof update === 'function' ? update(previous) : update);
    }, [enabled, setInput]);
    return { actionInput, setActionInput };
}

/** Steps are authored by ReviewStartSteps; empty focus inherits the submitted request. */
export function readReviewLauncherSteps(input: Record<string, unknown>): readonly ReviewDraftStep[] {
    return Array.isArray(input.steps) ? input.steps as ReviewDraftStep[]
        : [{ kind: 'review', reviewers: readReviewLauncherReviewers(input), instructions: '' }];
}

function readReviewLauncherChoiceForEngine(choices: readonly ExecutionRunLauncherBackendChoice[], engineId: string) {
    const matchesEngine = matchReviewEngineInventoryIdV1(engineId);
    return choices.find(item => matchesEngine({ engineId: item.reviewEngineId ?? item.backendId, value: item.targetKey }));
}

/** An explicitly placed Provider can proceed to normal Start admission when the Machine withholds Account inventory. */
export function canStartReviewWithoutAccountInventory(input: Record<string, unknown>, instructions: string): boolean {
    const compiled = compileReviewLauncherInput({ ...input, target: { kind: 'detached' } }, instructions, null);
    const reviewers = readReviewLauncherReviewers(compiled);
    const [reviewer] = reviewers;
    if (compiled.narrator !== undefined || (Array.isArray(compiled.outputs) && compiled.outputs.includes('walkthrough'))) return false;
    if (reviewer?.kind === 'model') {
        // Add an agent authors a concrete launch. Its Workflow step owns admission and does not resolve a Review engine.
        const { modelSelection, profileId } = reviewer.launch;
        return reviewers.length === 1 && compiled.steps === undefined && compiled.then !== 'fix' && profileId === undefined
            && modelSelection !== undefined && readSessionModelSelectionProviderConnectionId(modelSelection) !== null;
    }
    if (reviewer?.kind !== 'engine' || reviewer.profileId !== undefined || reviewer.runnerAgentTarget !== undefined) return false;
    const selection = readInitialDetachedReviewEngineRunSelectionV1(compiled)?.selection;
    return !!selection && !!readBackgroundRunAgentTargetV1(selection)
        && (selection.teamCredentialModel !== undefined || readBackgroundRunSignInNeedsV1(selection).providerConnectionIds.size > 0);
}

/** An explicit Profile resolves through the selected rows of the same inventory read. */
export function readReviewInventoryItemForReviewer(
    inventory: ReviewEngineInventory | undefined,
    reviewer: Pick<ReviewEngineReviewerSelectionV1, 'engineId' | 'profileId' | 'profileSourceCustody'>,
    defaultItem?: ReviewEngineListItem,
): ReviewEngineListItem | undefined {
    const matchesEngine = matchReviewEngineInventoryIdV1(reviewer.engineId);
    if (!reviewer.profileId) return defaultItem ?? inventory?.items.find(matchesEngine);
    const rows = inventory?.selectionItems ?? inventory?.items ?? [];
    return selectReviewEngineProfileRowV1(rows, { profileId: reviewer.profileId, profileSourceCustody: reviewer.profileSourceCustody }, matchesEngine);
}

export function readReviewInventoryOptionsProfile(
    inventory: ReviewEngineInventory | undefined, item: ReviewEngineListItem | undefined,
) {
    return item?.enabled && item.profileId ? inventory?.executionRunProfiles?.find(profile => profile.available
        && profile.id === item.profileId && (item.profileSourceCustody
            ? profile.sourceCustody && pluginSourceCustodyV1Equal(profile.sourceCustody, item.profileSourceCustody)
            : profile.sourceCustody === null)) : undefined;
}

/** The Machine can't run this reviewer's chosen Profile. The start settles it alone, so it never holds back the others. */
export function isReviewLauncherReviewerUnavailable(inventory: ReviewEngineInventory | undefined, reviewer: ReviewReviewerSelectionInputV1): boolean {
    return inventory !== undefined && reviewer.kind === 'engine' && reviewer.profileId !== undefined
        && readReviewInventoryItemForReviewer(inventory, reviewer)?.enabled !== true;
}

/**
 * The engine costs a review roster asks the person to accept for this start (lab start-deep): one per engine reviewer
 * whose inventory item carries a cost consent. The sheet draws these rows and the Start gate reads the same list, so a
 * roster with an unaccepted cost can't start; server admission still refuses it on its own. Only the person's own tick
 * accepts: the setting for paid automatic work speaks for starts nobody is at, and the Machine reads it there.
 */
export function readReviewLauncherCostConsents(
    input: Record<string, unknown>,
    choices: readonly ExecutionRunLauncherBackendChoice[],
    inventory?: ReviewEngineInventory,
) {
    return readReviewLauncherSteps(input).flatMap((step, stepIndex) => step.reviewers.flatMap((reviewer, reviewerIndex) => {
        if (reviewer.kind !== 'engine') return [];
        const choice = readReviewLauncherChoiceForEngine(choices, reviewer.engineId);
        const item = readReviewInventoryItemForReviewer(inventory, reviewer, choice?.reviewInventoryItem);
        const consent = item?.costConsent;
        if (!choice || !consent) return [];
        return [{ stepIndex, reviewerIndex, choice, consent, profileId: item.profileId, accepted: reviewer.options?.[consent.optionKey] === true }];
    }));
}

export function decideReviewLauncherChoiceWrites(choice: ExecutionRunLauncherBackendChoice, role?: RoleRailItem) {
    const capabilities = choice.agentCatalogEntry?.capabilities;
    return decidePickedReviewToolWritesV1(role && { roleId: role.roleId, workspaceWrites: role.handsOff ? 'deny' : 'allow' },
        capabilities?.sessions ?? capabilities?.executionRuns);
}

/** A reviewer chosen as a Role: an Agent that runs this one role by name, whatever the start's own role is. */
export function isReviewLauncherRoleReviewer(reviewer: ReviewReviewerSelectionV1, roles: readonly RoleRailItem[]):
    reviewer is Extract<ReviewReviewerSelectionV1, { kind: 'engine' }> & Readonly<{ roleId: string }> {
    return reviewer.kind === 'engine' && reviewer.roleId !== undefined && roles.some(role => role.roleId === reviewer.roleId);
}

/** The id of a Role's row in Who; its options hang from the same id. */
export const reviewLauncherRoleRowId = (roleId: string) => `review-role:${roleId}`;

/** The picked reviewers that start although nothing keeps them from changing files, for the one line that says so. */
export function readReviewLauncherFileChangers(
    input: Record<string, unknown>,
    choices: readonly ExecutionRunLauncherBackendChoice[],
    roles: readonly RoleRailItem[],
): string | null {
    const agents = new Set(readReviewLauncherSteps(input).flatMap(step => step.reviewers).flatMap(reviewer => {
        if (reviewer.kind !== 'engine') return [];
        const choice = readReviewLauncherChoiceForEngine(choices, reviewer.engineId);
        const role = roles.find(item => item.roleId === (reviewer.roleId ?? resolveExecutionRunImplicitRoleIdV1('review')));
        return choice?.agentCatalogEntry?.capabilities && decideReviewLauncherChoiceWrites(choice, role) === 'may_change_files' ? [choice.title] : [];
    }));
    return agents.size > 0 ? joinList([...agents]) : null;
}

/** Existing launch controls receive only the roster of the step they edit. */
export function updateReviewLauncherStepInput(input: Record<string, unknown>, stepIndex: number,
    update: React.SetStateAction<Record<string, unknown>>): Record<string, unknown> {
    const steps = readReviewLauncherSteps(input);
    const step = steps[stepIndex];
    if (!step) return input;
    const { steps: _steps, ...shared } = input;
    const current = { ...shared, reviewers: step.reviewers };
    const updated = typeof update === 'function' ? update(current) : update;
    const next = steps.map((value, index) => index === stepIndex
        ? { ...value, reviewers: readReviewLauncherReviewers(updated) } : value);
    return { ...input, steps: next, reviewers: next[0]?.reviewers ?? [] };
}

/** Run QA: testers alone, with no reviewer before them. */
export function reviewLauncherRunsOnlyTryIt(input: Record<string, unknown>): boolean {
    return readReviewLauncherSteps(input).every(isReviewTryItStep);
}

/** Where an authored step stands in the start itself, which leaves out a Try it step nobody tries. */
export function reviewLauncherStartStepIndex(input: Record<string, unknown>, stepIndex: number): number {
    return readReviewLauncherSteps(input).slice(0, stepIndex).filter(step => !isReviewTryItStep(step) || step.reviewers.length > 0).length;
}

/** Some tester would start with no address to open. */
export function reviewLauncherNeedsTryItApp(input: Record<string, unknown>, shownAppUrl: string | null): boolean {
    return readReviewLauncherSteps(input).some(step => isReviewTryItStep(step) && step.reviewers.length > 0
        && !step.tryIt.app && shownAppUrl === null);
}

/** The app the sheet names by itself becomes the start's own, so what starts (or is saved) is what was shown. */
export function settleReviewLauncherTryItApp(input: Record<string, unknown>, shownAppUrl: string | null): Record<string, unknown> {
    if (!shownAppUrl || !readReviewLauncherSteps(input).some(isReviewTryItStep)) return input;
    return { ...input, steps: readReviewLauncherSteps(input).map(step => isReviewTryItStep(step)
        ? { ...step, tryIt: { app: { url: shownAppUrl }, ...step.tryIt } } : step) };
}

export function compileReviewLauncherInput(input: Record<string, unknown>, instructions: string,
    sourceSession: Readonly<{ serverId: string; sessionId: string }> | null,
): Record<string, unknown> {
    const { steps: _steps, outputs, then, ...rest } = input;
    const steps = readReviewLauncherSteps(input).flatMap((step): ReviewDraftStep[] => {
        if (!isReviewTryItStep(step)) return [{ ...step, instructions: step.instructions.trim() || instructions }];
        const tried = compileReviewTryItStep(step, { appUrl: null, instructions });
        return tried ? [tried] : [];
    });
    // Run QA asks neither what follows the findings nor for a walkthrough, so neither is sent.
    const reviews = !reviewLauncherRunsOnlyTryIt(input);
    return { ...rest, ...(reviews && then !== undefined ? { then } : {}),
        ...(reviews && Array.isArray(outputs) && outputs.length > 0 ? { outputs } : {}), instructions: steps.length === 1 ? steps[0]!.instructions : instructions,
        // Only a step has targets; the start's own roster names the same people without them.
        reviewers: (steps[0]?.reviewers ?? []).map(withoutReviewTesterTargets),
        ...(steps.length > 1 || steps.some(isReviewTryItStep) ? { steps } : {}),
        ...(sourceSession && steps.some(step => step.reviewers.some(reviewer => reviewer.kind !== 'person'
            && reviewer.includeSessionTranscript === true)) ? { sourceSession } : {}),
    };
}

/** A composed Review starts a Role that names an engine on that alone; every other start hands it the Session's account. */
export function reviewLauncherRolesStartApart(input: Record<string, unknown>): boolean {
    return requiresReviewWorkflowCompositionV1(compileReviewLauncherInput(input, '', null));
}

/** Scalar launch controls and the first step edit the same roster. */
function synchronizeReviewLauncherSteps(input: Record<string, unknown>): Record<string, unknown> {
    return Array.isArray(input.steps) ? { ...input, steps: readReviewLauncherSteps(input).map((step, index) => index === 0
        ? { ...step, reviewers: input.reviewers } : step) } : input;
}

/** Panel members are ordinary roster slots, each retaining its own launch configuration. */
export function appendReviewLauncherEngineMember(input: Record<string, unknown>, index: number): Record<string, unknown> {
    const reviewers = readReviewLauncherReviewers(input);
    const member = reviewers[index];
    const first = member?.kind === 'engine' ? reviewers.find(reviewer => reviewer.kind === 'engine' && reviewer.engineId === member.engineId) : null;
    return member?.kind === 'engine'
        ? synchronizeReviewLauncherSteps({ ...input, reviewers: [...reviewers, { ...first }] }) : input;
}

/** Scope the existing scalar controls to exactly one intentional invocation. */
export function updateReviewLauncherReviewerInput(input: Record<string, unknown>, index: number,
    update: React.SetStateAction<Record<string, unknown>>): Record<string, unknown> {
    const reviewers = readReviewLauncherReviewers(input);
    const current = reviewers[index];
    if (current?.kind !== 'engine') return input;
    const next = updateReviewLauncherEngineConfiguration({ ...input, reviewers: [current] }, projected => {
        // Scalar controls do not own the roster; projecting it twice can erase a new account choice.
        const { reviewers: roster, ...configuration } = projected;
        const updated = typeof update === 'function' ? update(configuration) : update;
        return { ...updated, reviewers: roster };
    });
    const selected = readReviewLauncherReviewers(next)[0];
    if (!selected) return input;
    return synchronizeReviewLauncherSteps({ ...input, reviewers: reviewers.map((reviewer, at) => at === index ? selected : reviewer) });
}
