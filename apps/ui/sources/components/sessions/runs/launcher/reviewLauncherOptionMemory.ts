import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { jsonSchemaContainsReference } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { readInputPath } from '@happier-dev/protocol/inputs/inputPredicates';
import { resolveEffectiveInputFields, writeInputPath } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveDeclaredInputLeaves } from '@happier-dev/protocol/plugins/actions/v2';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { embedProtocolJsonSchema } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { projectReviewRunnerOptionContextV1, ReviewEngineInputSchema, reviewReviewerIdForSelectionV1, type ReviewEngineInput, type ReviewEngineReviewerSelectionV1, type ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { ReviewEngineInventory } from '@happier-dev/protocol/reviews/reviewEngines';
import type { ReviewStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';

import { readReviewInventoryItemForReviewer, readReviewLauncherReviewers, readReviewLauncherSteps } from './reviewLauncherSelection';
import type { ExecutionRunLauncherBackendChoice } from './resolveExecutionRunLauncherBackendChoices';
import type { ExecutionRunLauncherProfileChoice } from './resolveExecutionRunLauncherProfileChoices';
import { pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';

export function resolveReviewLauncherProfile(reviewer: ReviewEngineReviewerSelectionV1,
    choices: readonly ExecutionRunLauncherBackendChoice[],
    profiles: readonly ExecutionRunLauncherProfileChoice[], inventory: ReviewEngineInventory | undefined) {
    const choice = choices.find(candidate => (candidate.reviewEngineId ?? candidate.backendId) === reviewer.engineId);
    const item = readReviewInventoryItemForReviewer(inventory, reviewer, choice?.reviewInventoryItem);
    const profile = profiles.find(candidate => item && candidate.id === item.profileId
        && (!item.profileSourceCustody || pluginSourceCustodyV1Equal(candidate.sourceCustody, item.profileSourceCustody)));
    const target = choice ? parseBackendTargetKeyV2(choice.targetKey) : undefined;
    const agent = target?.kind === 'agent' ? target.identity : undefined;
    const identity = parseQualifiedPluginContributionKey(item?.engineId) ?? agent;
    const key = identity && profile ? `${buildQualifiedPluginContributionKey(identity)}:${profile.id}` : undefined;
    return { choice, item, profile, key, predicateContext: projectReviewRunnerOptionContextV1(reviewer,
        !item?.runnerAgents?.length ? agent : undefined) };
}

type ReviewProfileResolution = ReturnType<typeof resolveReviewLauncherProfile>;

function safeOptions(value: ReviewEngineInput, { profile, predicateContext }: ReviewProfileResolution): ReviewEngineInput {
    const schema = profile?.optionsSchema;
    if (!profile || !schema) return {};
    const fields = resolveEffectiveInputFields({ inputHints: profile.optionsInputHints },
        { ...value, ...predicateContext }, { includeHidden: true });
    const excluded = fields.flatMap(field => !field.visible || !field.widget
        || field.widget === 'secret' || (field.inputType && 'hostType' in field.inputType
            && (field.inputType.hostType === 'savedSecretReference' || field.inputType.hostType === 'hostedWorkerSecret')) ? [field.path] : []);
    const overlaps = (path: string) => excluded.some(blocked =>
        path === blocked || path.startsWith(blocked + '.') || blocked.startsWith(path + '.'));
    let safe: Readonly<Record<string, unknown>> = {};
    for (const { path } of fields) {
        if (overlaps(path)) continue;
        const fieldValue = readInputPath(value, path);
        if (fieldValue === undefined) continue;
        for (const leaf of resolveDeclaredInputLeaves(schema, path, 'conditional-field') ?? []) {
            const retainedSchema = jsonSchemaContainsReference(leaf) ? {
                $defs: { options: embedProtocolJsonSchema(schema, ['$defs', 'options']) },
                allOf: [embedProtocolJsonSchema(leaf, ['$defs', 'options'])],
            } : leaf;
            const parsed = createStoredReadSchema(createPluginJsonSchemaZodValueAdapter(retainedSchema)).safeParse(fieldValue);
            if (!parsed.success) continue;
            safe = writeInputPath(safe, path, parsed.data);
            break;
        }
    }
    return ReviewEngineInputSchema.parse(safe);
}

export function readRememberedReviewOptions(remembered: Readonly<Record<string, ReviewEngineInput>> | undefined,
    resolution: ReviewProfileResolution): ReviewEngineInput | undefined {
    if (!resolution.key || !resolution.profile?.available) return undefined;
    const value = remembered?.[resolution.key];
    if (!value) return undefined;
    const retained = safeOptions(value, resolution);
    return Object.keys(retained).length ? retained : undefined;
}

export function applyRememberedReviewOptions(input: Record<string, unknown>,
    optionsForReviewer: (reviewer: ReviewEngineReviewerSelectionV1) => ReviewEngineInput | undefined): Record<string, unknown> {
    let changed = false;
    const steps = readReviewLauncherSteps(input).map(step => ({ ...step, reviewers: step.reviewers.map(reviewer => {
        if (reviewer.kind !== 'engine' || reviewer.options !== undefined) return reviewer;
        const options = optionsForReviewer(reviewer);
        if (!options) return reviewer;
        changed = true;
        return { ...reviewer, options };
    }) }));
    return changed ? { ...input, reviewers: steps[0]?.reviewers, ...(Array.isArray(input.steps) ? { steps } : {}) } : input;
}

/** The draft may be incomplete. Only declared, visible, non-secret reviewer options can outlive the sheet. */
export function projectUnsentReviewInput(input: Record<string, unknown>,
    resolve: (reviewer: ReviewEngineReviewerSelectionV1) => ReviewProfileResolution): Record<string, unknown> {
    const safeReviewer = (reviewer: ReviewReviewerSelectionV1) =>
        reviewer.kind === 'engine' && reviewer.options !== undefined
            ? { ...reviewer, options: safeOptions(reviewer.options, resolve(reviewer)) } : reviewer;
    const { engines: _legacyOptions, options: _options, ...form } = input;
    return {
        ...form,
        ...(Array.isArray(input.reviewers) ? { reviewers: readReviewLauncherReviewers(input).map(safeReviewer) } : {}),
        ...(Array.isArray(input.steps) ? { steps: readReviewLauncherSteps(input)
            .map(step => ({ ...step, reviewers: step.reviewers.map(safeReviewer) })) } : {}),
    };
}

export function readAcceptedReviewOptionMemory(input: Record<string, unknown>, acceptance: ReviewStartActionResultV1,
    resolve: (reviewer: ReviewEngineReviewerSelectionV1) => ReviewProfileResolution): Record<string, ReviewEngineInput> {
    if (acceptance.kind === 'outcome_unknown') return {};
    const accepted = acceptance.kind === 'native' ? new Set(acceptance.runs.map(run => run.key)) : null;
    return Object.fromEntries(readReviewLauncherSteps(input).flatMap((step, stepIndex) =>
        step.reviewers.flatMap((reviewer, index) => {
            if (reviewer.kind !== 'engine' || (accepted && !accepted.has(reviewReviewerIdForSelectionV1(index, stepIndex)))) return [];
            const resolution = resolve(reviewer);
            return resolution.key && resolution.profile?.optionsSchema
                ? [[resolution.key, safeOptions(reviewer.options ?? {}, resolution)] as const] : [];
        })));
}
