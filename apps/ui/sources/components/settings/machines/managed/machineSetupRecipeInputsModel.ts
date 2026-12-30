import { isMachineSetupRecipeItemV1, type MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { machineRecipeInputConstraintsSatisfiedV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { compilePluginJsonSchema, describePluginJsonSchemaValueIssues, isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { seedInputByFieldHints } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { omitBlankSoftwareInputs, readSoftwareInputFields } from '@/components/store/StoreSoftwareInputs';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';

/** Selected recipes reuse their own schema and Action fields; absent declarations remain the native Plan's decision. */
export function readMachineSetupRecipeInputState(setup: MachineSetupV1, projection: PluginUiProjectionModel | null,
    options: Readonly<{ suppliedInputKeys?: readonly string[]; requiredInputKeys?: readonly string[] }> = {}) {
    const supplied = new Set(options.suppliedInputKeys);
    // A recipe may ask a nested input as its own fields ("endpoint.host"); they belong to the input they fill.
    const inputKey = (path: string) => path.split('.', 1)[0]!;
    const rows = (setup.items ?? []).flatMap((item, index) => {
        if (!isMachineSetupRecipeItemV1(item)) return [];
        const ref = item.selection.ref;
        const recipe = projection?.machineRecipesById[`${ref.pluginId}/${ref.recipeId}`];
        if (!recipe || recipe.definition.revision !== ref.revision) return [];
        const input = typeof item.selection.inputs === 'object' && item.selection.inputs !== null && !Array.isArray(item.selection.inputs)
            ? item.selection.inputs : {};
        const hints = normalizePluginActionInputHintsV2(recipe.definition.inputHints, recipe.definition.inputSchema);
        const form = readSoftwareInputFields(hints ? {
            ...hints,
            fields: hints.fields.filter(field => !supplied.has(inputKey(field.path)))
                .map(field => options.requiredInputKeys?.includes(inputKey(field.path)) ? { ...field, required: true } : field),
        } : undefined, input);
        const inputs = typeof item.selection.inputs === 'object' && item.selection.inputs !== null && !Array.isArray(item.selection.inputs)
            ? omitBlankSoftwareInputs(input) ?? {} : item.selection.inputs;
        const validate = compilePluginJsonSchema(recipe.definition.inputSchema);
        const matches = isValidPluginJsonSchemaValue(validate, inputs);
        const issues = matches ? [] : describePluginJsonSchemaValueIssues(validate);
        // Host preparation fills these absent top-level inputs before native Plan.
        // Keep the original schema and every other issue authoritative in review.
        const schemaValid = matches || issues.length > 0 && issues.every(issue => [...supplied].some(key =>
            !Object.hasOwn(input, key) && issue.pointer === `/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`));
        const valid = form.missing === null && schemaValid
            && machineRecipeInputConstraintsSatisfiedV1(recipe.definition, inputs);
        // Fields whose present value the recipe refuses, or that it still lacks.
        const refused = form.fields.filter(field => {
            const pointer = `/${field.path.split('.').join('/')}`;
            return issues.some(issue => issue.pointer === pointer || issue.pointer.startsWith(`${pointer}/`));
        });
        return [{ index, recipe, input, ...form, refused, valid }];
    });
    return { valid: rows.every(row => row.valid), rows };
}

/**
 * A review starts from each selected recipe's declared defaults (its own input hints), so what is left to ask is only
 * what the recipe cannot decide. Values already chosen stay; recipes this projection does not know are left as they are.
 */
export function seedMachineSetupRecipeInputDefaults(setup: MachineSetupV1, projection: PluginUiProjectionModel | null): MachineSetupV1 {
    if (!setup.items) return setup;
    let changed = false;
    const items = setup.items.map((item) => {
        if (!isMachineSetupRecipeItemV1(item)) return item;
        const ref = item.selection.ref;
        const recipe = projection?.machineRecipesById[`${ref.pluginId}/${ref.recipeId}`];
        if (!recipe || recipe.definition.revision !== ref.revision) return item;
        const input = item.selection.inputs;
        if (typeof input !== 'object' || input === null || Array.isArray(input)) return item;
        const hints = normalizePluginActionInputHintsV2(recipe.definition.inputHints, recipe.definition.inputSchema);
        const seeded = seedInputByFieldHints({ inputHints: hints }, input as Record<string, unknown>);
        if (Object.keys(seeded).length === Object.keys(input).length) return item;
        changed = true;
        return { ...item, selection: { ...item.selection, inputs: seeded as typeof input } };
    });
    return changed ? { ...setup, items } : setup;
}
