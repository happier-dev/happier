import { getTranslationValue } from '@/text';
import { t } from '@/text';
import type { SupportedLanguage } from '@/text/_all';
import { isJsonObject, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { BuiltinWorkflowIdV1 } from '@happier-dev/protocol/workflows/builtins/catalog';

import { readWorkflowBrowserSizeInputV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { supportsWorkflowAnotherRoundV1 } from '@happier-dev/protocol/workflows/workflowStartPreparationV1';
import {
    resolvePluginLocalizedStringV2Text,
    type PluginLocalizedStringV2,
} from '@happier-dev/protocol/plugins/contributions/public-types';
import {
    walkWorkflowBlocks,
    workflowDefinitionInvocationBlocksV1,
    workflowInputTitle,
    type WorkflowBlock,
    type WorkflowDefinitionV1,
    type WorkflowInputDefinition,
} from '@happier-dev/protocol/workflows/workflowV1';

function readWorkflowTranslation(key: string, language?: SupportedLanguage): string | undefined {
    const translation = getTranslationValue(key, language);
    return typeof translation === 'string' ? translation : undefined;
}

export function resolveWorkflowInputCopy(text: PluginLocalizedStringV2): string {
    if (typeof text === 'string') return text;
    return resolvePluginLocalizedStringV2Text(text, readWorkflowTranslation(text.key));
}

export function resolveWorkflowInputTitle(input: WorkflowInputDefinition): string {
    if (input.presentation?.title === undefined && isWorkflowBrowserSizeInput(input)) return t('workflowSuites.sizes.size');
    if (input.name === 'steps' && input.presentation?.title === undefined) {
        const label = readWorkflowTranslation('workflows.tabs.steps');
        if (label !== undefined) return label;
    }
    return workflowInputTitle(input, resolveWorkflowInputCopy);
}

/** Groups introduced by the experiment recipe reuse the existing localized step copy. */
export function workflowBuiltinStepCopyId(builtinId: BuiltinWorkflowIdV1, blockId: string): string {
    if (builtinId !== 'builtin:improve-through-experiments') return blockId;
    if (blockId === 'visitor-experiment' || blockId === 'visitor-round') return 'visitor-rounds';
    return blockId === 'trial-work' ? 'trials' : blockId;
}

function resolveWorkflowBuiltinStepName(
    builtinId: BuiltinWorkflowIdV1,
    block: Pick<WorkflowBlock, 'id'>,
    language?: SupportedLanguage,
): string | undefined {
    return readWorkflowTranslation(`workflows.builtins.previewSteps.${builtinId}.${workflowBuiltinStepCopyId(builtinId, block.id)}`, language);
}

/** Built-in copy used by the picker, editor and launch form. Saved definitions keep their authored copy; `shipped` leaves alone whatever no longer reads like the built-in. */
export function localizeWorkflowBuiltinDefinition(
    builtinId: BuiltinWorkflowIdV1,
    definition: WorkflowDefinitionV1,
    language?: SupportedLanguage,
    shipped?: WorkflowDefinitionV1,
): WorkflowDefinitionV1 {
    // The catalog definition is already a document of JSON values. Only the presentation copy is edited.
    const localized = JSON.parse(JSON.stringify(definition)) as WorkflowDefinitionV1;
    const blocks = (source: WorkflowDefinitionV1) => [...walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(source))];
    const steps = shipped && new Map(blocks(shipped).flatMap((block) => [block, ...(block.kind === 'parallel' ? block.branches : [])]).map((step) => [step.id, step]));
    const localizeName = (step: Pick<WorkflowBlock, 'id' | 'name'>) => {
        if (steps && steps.get(step.id)?.name !== step.name) return;
        const name = resolveWorkflowBuiltinStepName(builtinId, step, language);
        if (name !== undefined) Object.assign(step, { name });
    };
    for (const block of blocks(localized)) {
        localizeName(block);
        if (block.kind === 'parallel') block.branches.forEach(localizeName);
        if (block.kind === 'wait' && (!steps || sameWaitWords(block, steps.get(block.id)))) localizeWorkflowBuiltinWait(builtinId, block, language);
    }
    return { ...localized, inputs: localized.inputs.map(input => localizeWorkflowBuiltinInput(input, language)) };
}

type WorkflowWaitBlock = Extract<WorkflowBlock, { kind: 'wait' }>;

function sameWaitWords(block: WorkflowWaitBlock, shipped: object | undefined): boolean {
    const words = (wait: WorkflowWaitBlock) => JSON.stringify([wait.document.text, wait.choices?.map(({ id, label }) => [id, label])]);
    return shipped !== undefined && 'kind' in shipped && shipped.kind === 'wait' && words(block) === words(shipped as WorkflowWaitBlock);
}

function localizeWorkflowBuiltinWait(builtinId: BuiltinWorkflowIdV1, block: WorkflowWaitBlock, language?: SupportedLanguage): void {
    const key = `workflows.builtins.previewWaits.${builtinId}.${block.id}`;
    const text = readWorkflowTranslation(`${key}.text`, language);
    if (text !== undefined) Object.assign(block.document, { text });
    for (const choice of block.choices ?? []) {
        const label = readWorkflowTranslation(`${key}.choices.${choice.id}`, language);
        if (label !== undefined) Object.assign(choice, { label });
    }
}

/** What a built-in gives back, with its fields under their names and its own way in words. The stored value stays as it is. */
export function localizeWorkflowBuiltinResult(catalogRef: string, result: JsonValue): Readonly<{ titles: Readonly<Record<string, string>>; shown: JsonValue }> | null {
    if (!isJsonObject(result)) return null;
    const titles = Object.fromEntries(Object.keys(result).flatMap((name) => {
        const title = readWorkflowTranslation(`workflows.builtins.previewResults.${catalogRef}.${name}`);
        return title === undefined ? [] : [[name, title]];
    }));
    if (Object.keys(titles).length === 0) return null;
    const way = titles.mode === undefined || typeof result.mode !== 'string' ? undefined : readWorkflowTranslation(`experiments.ways.${result.mode}.title`);
    // That nothing was kept is no fact of its own beside how it ended.
    const { keptVersion, ...rest } = result;
    const shown = keptVersion !== undefined && isJsonObject(keptVersion) && keptVersion.status === 'none' ? rest : result;
    return { titles, shown: way === undefined ? shown : { ...shown, mode: way } };
}

function localizeWorkflowBuiltinInput(input: WorkflowInputDefinition, language?: SupportedLanguage): WorkflowInputDefinition {
    const { presentation } = input;
    const resolveCopy = (copy: PluginLocalizedStringV2) => typeof copy === 'string' ? copy
        : resolvePluginLocalizedStringV2Text(copy, readWorkflowTranslation(copy.key, language));
    const key = input.name === 'reviewers' ? 'workflows.builtins.reviewAndConverge.inputs.engines'
        : `workflows.builtins.previewInputs.${input.name}`;
    const title = presentation?.title === undefined
        ? readWorkflowTranslation(key, language) ?? readWorkflowTranslation(`workflows.page.fields.${input.name}`, language)
        : resolveCopy(presentation.title);
    if (!presentation && (title === undefined || !isWorkflowPersonInput(input))) return input;
    return {
        ...input,
        presentation: {
            ...(title === undefined ? {} : { title }),
            ...(presentation?.description === undefined ? {} : { description: resolveCopy(presentation.description) }),
            ...(presentation?.placeholder === undefined ? {} : { placeholder: resolveCopy(presentation.placeholder) }),
            ...(presentation?.optionLabels === undefined ? {} : {
                optionLabels: Object.fromEntries(Object.entries(presentation.optionLabels).map(([value, copy]) => [value, resolveCopy(copy)])),
            }),
        },
    };
}

/**
 * Inputs the host binds when it starts a Run:
 * - `previousRoundContext`: Another round reads the prior Run's outcomes into it; a first start keeps its default.
 * - `triggerId`: the starting trigger passes its own id (Keep going's Goal trigger).
 * - `diffFingerprint`: the daemon fingerprints the origin workspace so an unchanged diff is not reviewed again.
 * Only optional ones are hidden: a required input stays askable, so a form never hides what it needs to start.
 */
const HOST_BOUND_WORKFLOW_INPUTS: ReadonlySet<string> = new Set(['triggerId', 'diffFingerprint']);

export function isWorkflowHostBoundInput(input: WorkflowInputDefinition): boolean {
    return !input.required && (HOST_BOUND_WORKFLOW_INPUTS.has(input.name) || supportsWorkflowAnotherRoundV1({ inputs: [input] }));
}

/** The size a saved test opens its browser in: structured, yet chosen from a list of sizes. */
export const isWorkflowBrowserSizeInput = (input: WorkflowInputDefinition): boolean => readWorkflowBrowserSizeInputV1([input]) !== undefined;

/**
 * Whether a person is asked for this input on a Run form. Not the host-bound ones, and not a structured (JSON)
 * value its declaration gives no way to fill (no input type, choices or presentation): a bare box of JSON is a form
 * that cannot succeed. Agents, saved definitions and the Action surface still set it. A required one with no default
 * stays asked, so a form never hides what Start needs (FIN-DESIGN-ACCEPT-9 X2).
 */
export function isWorkflowPersonInput(input: WorkflowInputDefinition): boolean {
    if (isWorkflowHostBoundInput(input)) return false;
    const unpresentedStructure = input.valueType === 'json' && input.presentation === undefined && !isWorkflowChoiceInput(input)
        && !isWorkflowBrowserSizeInput(input);
    return !unpresentedStructure || (input.required && input.default === undefined);
}

/** The inputs a person is asked for in the picker preview, its "Asks for" line and every Run form. */
export function listWorkflowPersonInputs<T extends WorkflowInputDefinition>(inputs: readonly T[]): readonly T[] {
    return inputs.filter(isWorkflowPersonInput);
}

/** A declared source, enum or input type is chosen, never typed into the main composer. */
export function isWorkflowChoiceInput(definition: Pick<WorkflowInputDefinition, 'optionsSourceId' | 'enum' | 'inputType'>): boolean {
    return definition.optionsSourceId !== undefined || definition.enum !== undefined || definition.inputType !== undefined;
}

/** A bound prose field takes precedence over the first free-text input. */
export function findWorkflowMainInput<T extends WorkflowInputDefinition>(inputs: readonly T[], boundName?: string): T | undefined {
    return listWorkflowPersonInputs(inputs).find((input) => (boundName === undefined || input.name === boundName)
        && input.valueType === 'string' && !isWorkflowChoiceInput(input));
}
