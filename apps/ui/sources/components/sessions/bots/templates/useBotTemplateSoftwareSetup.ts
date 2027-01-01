import * as React from 'react';
import type { BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import type { BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { projectBotTemplateSoftwareFactsV1 } from '@happier-dev/protocol/bots/templates/botTemplateOperations';
import { MachineSetupPlanResultV1Schema, type MachineSetupPlanResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MissingMachineRecipeOptionsV1Schema } from '@happier-dev/protocol/inputs/machineSetupSoftwareOptions';
import type { MachineRecipeReferenceV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { PUBLIC_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/actionSpecs';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginJsonValueV2Schema, type PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { resolveEffectiveInputFields, seedInputByFieldHints } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import type { PluginProjectedMachineRecipeEntryV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { captureMachineContributionRegistryProjectionScope } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { useMachineField } from '@/sync/store/hooks';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';

type Software = BotTemplateSetupSelectionsV1['software'];
const EMPTY_SOFTWARE_CHOICES: Software = [];
type Props = Readonly<{
    needs: BotTemplateContentV1['needs']['software'];
    value?: Software;
    onChange?: (value: Software) => void;
    machineId: string | null;
    machineOnline: boolean | null;
    followCatalogChanges?: boolean;
    serverId: string | null;
    execution: ReturnType<typeof useMountedActionExecution>;
}>;

/** Reads the selected Machine once. The template Action owns the merged setup effect. */
export function useBotTemplateSoftwareSetup(props: Props) {
    const { machineId, machineOnline, serverId, execution, value = EMPTY_SOFTWARE_CHOICES, onChange } = props;
    const editing = Boolean(onChange);
    const homeId = serverId ? resolvePortableServerIdentityForRoutingId(serverId) : null;
    const observation = useMachineField(machineId ?? '', 'daemonState', 'setup', { serverId, enabled: Boolean(serverId && machineId && props.needs.length) });
    const [catalog, setCatalog] = React.useState<Readonly<{ key: string; recipes: readonly PluginProjectedMachineRecipeEntryV1[];
        missing: readonly MachineRecipeReferenceV1[] }> | null>(null);
    const latest = React.useRef({ needs: props.needs, value, onChange, catalog });
    latest.current = { needs: props.needs, value, onChange, catalog };
    const planNeeds = editing ? props.needs : props.needs.filter(need =>
        !observation?.recipes.some(recipe => sameStrictJsonValue(recipe.ref, need.recipe)));
    const followCatalog = props.followCatalogChanges === true && planNeeds.length > 0;
    const projection = React.useMemo(() => followCatalog && machineId && serverId
        ? captureMachineContributionRegistryProjectionScope({ machineId, serverId }) : null, [followCatalog, machineId, serverId]);
    const subscribe = React.useCallback((listener: () => void) => projection?.subscribe(listener) ?? (() => {}), [projection]);
    const readRevision = React.useCallback(() => projection?.readRevision() ?? 0, [projection]);
    const projectionRevision = React.useSyncExternalStore(subscribe, readRevision, readRevision);
    // A field edit changes the reviewed operands, never the discovery demand.
    const catalogKey = JSON.stringify([execution.binding?.scope, execution.binding?.revision, serverId, homeId, machineId,
        projectionRevision, planNeeds.map(need => need.recipe)]);
    const demandKey = JSON.stringify([catalogKey, machineOnline]);
    const demand = React.useMemo(() => ({ key: demandKey, refs: planNeeds.map(need => need.recipe) }), [demandKey]);
    // A recipe declaration remains useful while asleep; native installed facts do not.
    const currentCatalog = catalog?.key === catalogKey ? catalog : null;
    const recipes = currentCatalog?.recipes ?? [];
    const missingRecipeFor = (need: Props['needs'][number]) =>
        currentCatalog?.missing.find(ref => sameStrictJsonValue(ref, need.recipe));
    const recipeFor = (need: Props['needs'][number]) => recipes.find(recipe => recipe.pluginId === need.recipe.pluginId
        && recipe.definition.id === need.recipe.recipeId && recipe.definition.revision === need.recipe.revision);
    const [planned, setPlanned] = React.useState<Readonly<{ key: string; plan: MachineSetupPlanResultV1 | null }> | null>(null);
    const canReadCatalog = Boolean(homeId && machineId && machineOnline === true && demand.refs.length && execution.ready);
    const catalogPending = canReadCatalog && catalog?.key !== catalogKey;
    React.useEffect(() => {
        if (!canReadCatalog || !homeId || !machineId) return;
        const controller = new AbortController();
        void (async () => {
            const details = await execution.execute('action.options.resolve', { actionId: 'machines.setup.plan',
                fieldPath: 'sources.0.setup.items.0.selection.ref', draftInput: { homeId, machineId }, values: demand.refs },
            { signal: controller.signal }).catch(() => null);
            if (controller.signal.aborted) return;
            const parsedDetails = details?.ok ? PUBLIC_ACTION_OUTPUT_SCHEMAS['action.options.resolve'].safeParse(details.result) : null;
            const entries = parsedDetails?.success ? parsedDetails.data.machineRecipeDetails ?? [] : [];
            const refusal = details?.ok === false ? MissingMachineRecipeOptionsV1Schema.safeParse(details.details) : null;
            const missing = refusal?.success ? refusal.data.missingMachineRecipes : [];
            const { catalog: previousCatalog, ...current } = latest.current;
            // An Install chosen before its declaration arrives still receives the
            // canonical initial defaults; subsequent edits remain authoritative.
            const seeded = current.value.map(choice => {
                if (choice.selection.action !== 'install') return choice;
                const need = current.needs.find(need => need.key === choice.key);
                const recipe = need && entries.find(recipe => recipe.pluginId === need.recipe.pluginId
                    && recipe.definition.id === need.recipe.recipeId && recipe.definition.revision === need.recipe.revision);
                if (!recipe || previousCatalog?.key === catalogKey && previousCatalog.recipes.some(previous =>
                    previous.id === recipe.id && previous.definition.revision === recipe.definition.revision)) return choice;
                const inputs = recipeInputs(recipe, choice.selection.inputs);
                return sameStrictJsonValue(inputs, choice.selection.inputs) ? choice
                    : { ...choice, selection: { action: 'install' as const, inputs } };
            });
            if (!sameStrictJsonValue(seeded, current.value)) current.onChange?.(seeded);
            setCatalog({ key: catalogKey, recipes: entries, missing });
            if (missing.length) {
                setPlanned({ key: demand.key, plan: null });
                return;
            }
            const sources = [{ kind: 'direct', setup: { items: demand.refs.map(ref => ({ kind: 'softwareRecipe', selection: { ref,
                inputs: recipeInputs(entries.find(recipe => recipe.pluginId === ref.pluginId && recipe.definition.id === ref.recipeId
                    && recipe.definition.revision === ref.revision)),
            } })) } }];
            const result = await execution.execute('machines.setup.plan', { homeId, machineId, mode: 'effects', sources },
                { signal: controller.signal });
            if (controller.signal.aborted) return;
            const parsed = result.ok ? MachineSetupPlanResultV1Schema.safeParse(result.result) : null;
            setPlanned({ key: demand.key, plan: parsed?.success ? parsed.data : null });
        })().catch(() => {
            if (!controller.signal.aborted) setPlanned({ key: demand.key, plan: null });
        });
        return () => controller.abort();
    }, [canReadCatalog, catalogKey, demand, execution.execute, homeId, machineId]);
    const facts = projectBotTemplateSoftwareFactsV1(props.needs, machineOnline === true ? observation ?? null : null,
        machineOnline === true && planned?.key === demand.key ? planned.plan : null);
    const isSelectionValid = (key: string, selection: Software[number]['selection']) => {
        if (selection.action !== 'install') return true;
        const need = props.needs.find(item => item.key === key);
        if (need && missingRecipeFor(need)) return false;
        const recipe = need && recipeFor(need);
        return !recipe || createPluginJsonSchemaZodValueAdapter(recipe.definition.inputSchema).safeParse(selection.inputs).success;
    };
    const automatic = !editing ? [] : props.needs.flatMap(need => {
        if (need.requirement !== 'required' || facts.find(fact => fact.key === need.key)?.status !== 'found'
            || value.find(choice => choice.key === need.key)?.selection.action === 'install') return [];
        const recipe = recipeFor(need);
        if (catalogPending) return [];
        const selection = { action: 'install' as const, inputs: recipeInputs(recipe) };
        return isSelectionValid(need.key, selection) ? [{ key: need.key, selection }] : [];
    });
    const automaticKey = JSON.stringify(automatic);
    React.useEffect(() => {
        if (automatic.length) onChange?.([...value.filter(choice => !automatic.some(next => next.key === choice.key)), ...automatic]);
    }, [automaticKey, onChange, value]);
    const defaultInstall = (need: Props['needs'][number]): Extract<Software[number]['selection'], { action: 'install' }> | null => {
        if (!execution.ready || machineOnline !== true || planned?.key !== demand.key) return null;
        const recipe = recipeFor(need);
        if (!recipe) return null;
        const selection = { action: 'install' as const, inputs: recipeInputs(recipe) };
        return isSelectionValid(need.key, selection) ? selection : null;
    };
    return { facts, recipeFor, missingRecipeFor, isSelectionValid, defaultInstall, catalogPending, checked: planned?.key === demand.key };
}

export function recipeInputEditor(recipe: PluginProjectedMachineRecipeEntryV1, inputs: PluginJsonValueV2) {
    const hints = normalizePluginActionInputHintsV2(recipe.definition.inputHints, recipe.definition.inputSchema);
    const value = typeof inputs === 'object' && inputs !== null && !Array.isArray(inputs) ? inputs : {};
    const fields = resolveEffectiveInputFields({ inputHints: hints }, value);
    return hints && fields.length ? { hints, value, fields } : null;
}

export function parseRecipeInputEdit(value: Readonly<Record<string, unknown>>, current?: PluginJsonValueV2): PluginJsonValueV2 | undefined {
    const parsed = PluginJsonValueV2Schema.safeParse(value);
    if (!parsed.success) return undefined;
    return current !== undefined && sameStrictJsonValue(parsed.data, current) ? current : parsed.data;
}

export function recipeInputs(recipe: PluginProjectedMachineRecipeEntryV1 | undefined,
    current: Extract<Software[number]['selection'], { action: 'install' }>['inputs'] = {}) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) return current;
    const inputHints = recipe && normalizePluginActionInputHintsV2(recipe.definition.inputHints, recipe.definition.inputSchema);
    return PluginJsonValueV2Schema.parse(seedInputByFieldHints({ inputHints }, current));
}
