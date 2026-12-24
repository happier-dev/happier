import * as React from 'react';
import type { AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { resolveReviewCostConsentDefaultV1 } from '@happier-dev/protocol/reviews/reviewEngines';
import { selectReviewEngineProfileRowV1, type ReviewEngineInventory, type ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';
import { supportsAgentWorkspaceWriteDenial } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';
import { resolveExecutionRunImplicitRoleIdV1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import type { RoleRailItem } from '@/components/roles/rail/rolesRailTypes';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import {
    ReviewEngineReviewerSelectionV1Schema,
    ReviewReviewerSelectionV1Schema,
    requiresReviewWorkflowCompositionV1,
    reviewReviewerIdForSelectionV1,
    type ReviewEngineReviewerSelectionV1,
    type ReviewReviewerSelectionV1,
    type ReviewStepV1,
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
export function readReviewLauncherSteps(input: Record<string, unknown>): readonly ReviewStepV1[] {
    return Array.isArray(input.steps) ? input.steps as ReviewStepV1[]
        : [{ kind: 'review', reviewers: readReviewLauncherReviewers(input), instructions: '' }];
}

/** An explicit Profile resolves through the selected rows of the same inventory read. */
export function readReviewInventoryItemForReviewer(
    inventory: ReviewEngineInventory | undefined,
    reviewer: ReviewEngineReviewerSelectionV1,
    defaultItem?: ReviewEngineListItem,
): ReviewEngineListItem | undefined {
    const matchesEngine = (item: ReviewEngineListItem) => item.engineId === reviewer.engineId || item.value === reviewer.engineId;
    if (!reviewer.profileId) return defaultItem ?? inventory?.items.find(matchesEngine);
    const rows = inventory?.selectionItems ?? inventory?.items ?? [];
    return selectReviewEngineProfileRowV1(rows, { profileId: reviewer.profileId, profileSourceCustody: reviewer.profileSourceCustody }, matchesEngine);
}

/**
 * The engine costs a review roster asks the person to accept for this start (lab start-deep): one per engine reviewer
 * whose inventory item carries a cost consent. The sheet draws these rows and the Start gate reads the same list, so a
 * roster with an unaccepted cost can't start; server admission still refuses it on its own.
 */
export function readReviewLauncherCostConsents(
    input: Record<string, unknown>,
    choices: readonly ExecutionRunLauncherBackendChoice[],
    inventory?: ReviewEngineInventory,
    preference?: AccountSettings['paidAutomaticWorkV1'],
) {
    return readReviewLauncherSteps(input).flatMap((step, stepIndex) => step.reviewers.flatMap((reviewer, reviewerIndex) => {
        if (reviewer.kind !== 'engine') return [];
        const choice = choices.find(item => (item.reviewEngineId ?? item.backendId) === reviewer.engineId);
        const consent = readReviewInventoryItemForReviewer(inventory, reviewer, choice?.reviewInventoryItem)?.costConsent;
        if (!choice || !consent) return [];
        const explicit = reviewer.options?.[consent.optionKey];
        const accepted = resolveReviewCostConsentDefaultV1(explicit === undefined ? undefined : explicit === true, preference);
        return [{ stepIndex, reviewerIndex, choice, consent, accepted }];
    }));
}

/** A hands-off role needs an Agent that declares a way to keep from changing files; one that declares nothing is asked by the Machine. */
export function canReviewLauncherChoiceTakeRole(choice: ExecutionRunLauncherBackendChoice, role: RoleRailItem): boolean {
    const capabilities = choice.agentCatalogEntry?.capabilities;
    return !role.handsOff || !capabilities || supportsAgentWorkspaceWriteDenial(capabilities.sessions ?? capabilities.executionRuns);
}

/** A reviewer chosen as a Role: an Agent that runs this one role by name, whatever the start's own role is. */
export function isReviewLauncherRoleReviewer(reviewer: ReviewReviewerSelectionV1, roles: readonly RoleRailItem[]):
    reviewer is ReviewEngineReviewerSelectionV1 & Readonly<{ roleId: string }> {
    return reviewer.kind === 'engine' && reviewer.roleId !== undefined && roles.some(role => role.roleId === reviewer.roleId);
}

/** The id of a Role's row in Who; its options hang from the same id. */
export const reviewLauncherRoleRowId = (roleId: string) => `review-role:${roleId}`;

/**
 * The first reviewer the Machine will refuse because its role is hands-off and its Agent declares no way to keep
 * from changing files. The Machine still decides; this only says it before sending.
 */
export function readReviewLauncherHandsOffRefusal(
    input: Record<string, unknown>,
    choices: readonly ExecutionRunLauncherBackendChoice[],
    roles: readonly RoleRailItem[],
): Readonly<{ agent: string; role: string }> | null {
    for (const reviewer of readReviewLauncherSteps(input).flatMap(step => step.reviewers)) {
        if (reviewer.kind !== 'engine') continue;
        const choice = choices.find(item => (item.reviewEngineId ?? item.backendId) === reviewer.engineId);
        const role = roles.find(item => item.roleId === (reviewer.roleId ?? resolveExecutionRunImplicitRoleIdV1('review')));
        if (choice && role && !canReviewLauncherChoiceTakeRole(choice, role)) return { agent: choice.title, role: role.name };
    }
    return null;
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

export function compileReviewLauncherInput(input: Record<string, unknown>, instructions: string,
    sourceSession: Readonly<{ serverId: string; sessionId: string }> | null,
    paidCost?: Readonly<{ choices: readonly ExecutionRunLauncherBackendChoice[]; inventory?: ReviewEngineInventory; preference?: AccountSettings['paidAutomaticWorkV1'] }>,
): Record<string, unknown> {
    const { steps: _steps, outputs, ...rest } = input;
    const costs = paidCost ? readReviewLauncherCostConsents(input, paidCost.choices, paidCost.inventory, paidCost.preference) : [];
    const steps = readReviewLauncherSteps(input).map((step, stepIndex) => ({
        ...step,
        instructions: step.instructions.trim() || instructions,
        reviewers: step.reviewers.map((reviewer, reviewerIndex) => {
            if (reviewer.kind !== 'engine') return reviewer;
            const cost = costs.find(row => row.stepIndex === stepIndex && row.reviewerIndex === reviewerIndex);
            return cost ? { ...reviewer, options: { ...reviewer.options, [cost.consent.optionKey]: cost.accepted } } : reviewer;
        }),
    }));
    return { ...rest, ...(Array.isArray(outputs) && outputs.length > 0 ? { outputs } : {}), instructions: steps.length === 1 ? steps[0]!.instructions : instructions,
        reviewers: steps[0]?.reviewers ?? [],
        ...(steps.length > 1 ? { steps } : {}),
        ...(sourceSession && steps.some(step => step.reviewers.some(reviewer => reviewer.kind !== 'person'
            && reviewer.includeSessionTranscript === true)) ? { sourceSession } : {}),
    };
}

/** A composed Review starts each reviewer detached, so only an uncomposed start hands its reviewer the Session's route. */
export function reviewLauncherStartInheritsSession(input: Record<string, unknown>): boolean {
    return !requiresReviewWorkflowCompositionV1(compileReviewLauncherInput(input, '', null));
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
