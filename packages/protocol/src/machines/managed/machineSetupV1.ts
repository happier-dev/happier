import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../../json/storedReadSchema.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { listSecretReferenceOverlayV1BindingNames, readSecretReferenceOverlayV1Reference,
  type SavedSecretReferenceV1, SecretReferenceOverlayV1Schema } from '../../profiles/secretReferenceOverlayV1.js';
import { MachineRecipeSelectionV1Schema, MachineRecipeImpactV1Schema, MachineSetupScriptCheckV1Schema,
  type MachineRecipeReferenceV1, type MachineRecipeSelectionV1 } from '../setup/machineRecipeV1.js';
import { StoredAppPresetInputV1Schema, type DeploymentTemplateRefV1, type StoredAppPresetInputV1 } from '../../deployments/storedAppInputV1.js';
import { AgentIdV1Schema } from '../../agents/agentIdV1.js';
import { normalizeBundledAgentRoutingIdV1 } from '../../plugins/contributionIdentity.js';

/** Retain the first authored coordinate for each executable Agent identity. */
export function selectMachineSetupAgentItemsV1(setups: readonly MachineSetupV1[]) {
  const agents = new Set<string>();
  return setups.flatMap((setup, sourceIndex) => (setup.items ?? []).flatMap((item, itemIndex) => {
    if (item.kind !== 'agent') return [];
    const agentId = normalizeBundledAgentRoutingIdV1(item.agentId);
    if (agents.has(agentId)) return [];
    agents.add(agentId);
    return [{ sourceIndex, itemIndex, agentId }];
  }));
}

export type MachinePresetItemV1 =
  | Readonly<{ kind: 'setupRecipe'; selection: MachineRecipeSelectionV1 }>
  | Readonly<{ kind: 'softwareRecipe'; selection: MachineRecipeSelectionV1 }>
  | Readonly<{ kind: 'agent'; agentId: string }>
  | Readonly<{ kind: 'app'; definition: StoredAppPresetInputV1; authoredKey?: string }>;
export const MachinePresetItemV1Schema: z.ZodMiniType<MachinePresetItemV1> = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('setupRecipe'), selection: MachineRecipeSelectionV1Schema }),
  z.strictObject({ kind: z.literal('softwareRecipe'), selection: MachineRecipeSelectionV1Schema }),
  z.strictObject({ kind: z.literal('agent'), agentId: AgentIdV1Schema }),
  z.strictObject({ kind: z.literal('app'), definition: StoredAppPresetInputV1Schema,
    authoredKey: z.optional(z.string().check(z.trim(), z.minLength(1))) }),
]));

export type MachineSetupRecipeItemV1 = Extract<MachinePresetItemV1, { kind: 'setupRecipe' | 'softwareRecipe' }>;
export function isMachineSetupRecipeItemV1(item: MachinePresetItemV1): item is MachineSetupRecipeItemV1 {
  return item.kind === 'setupRecipe' || item.kind === 'softwareRecipe';
}

/** Recipe kind and pinned revision do not change which recipe a Setup already contains. */
export function readMachineSetupRecipeIdentityV1(ref: Pick<MachineRecipeReferenceV1, 'pluginId' | 'recipeId'>): string {
  return JSON.stringify([ref.pluginId, ref.recipeId]);
}

/** A catalog App's identity is its catalog item; a listing row can name it before its pin is read. */
export function readMachineSetupCatalogAppIdentityV1(ref: Pick<DeploymentTemplateRefV1, 'sourceId' | 'itemId'>): string {
  return createCanonicalJsonSigningInput(['catalog', ref.sourceId, ref.itemId]);
}

/** A catalog pin changes a deployment version, not which authored app it is. */
export function readMachineSetupAppIdentityV1(item: Extract<MachinePresetItemV1, { kind: 'app' }>): string | undefined {
  const definition = item.definition.definition;
  return definition.from === 'catalogApp'
    ? readMachineSetupCatalogAppIdentityV1(definition.templateRef)
    : item.authoredKey ? createCanonicalJsonSigningInput(['authored', item.authoredKey]) : undefined;
}

/** Stable public value type keeps nested Preset/Action declarations finite. */
export type MachineSetupScriptV1 = Readonly<{
  body: string;
  affects?: z.infer<typeof MachineRecipeImpactV1Schema>;
  check?: z.infer<typeof MachineSetupScriptCheckV1Schema>;
}>;
const scriptAffectsSchema = z.union([
  z.literal('none'),
  z.literal('dockerEngine'),
  z.strictObject({ services: z.array(z.string().check(z.trim(), z.minLength(1))) }),
]);
export const MachineSetupScriptV1Schema: z.ZodMiniType<MachineSetupScriptV1> = lazyZodSchema(() => z.strictObject({
  body: z.string(), affects: z.optional(scriptAffectsSchema), check: z.optional(MachineSetupScriptCheckV1Schema),
}));

export type MachineSetupV1 = Readonly<{
  toolchain?: { adapterId: string; config: string };
  items?: MachinePresetItemV1[];
  scripts?: MachineSetupScriptV1[];
  secretRefs?: z.infer<typeof SecretReferenceOverlayV1Schema>;
}>;

export function readMachineSetupScriptSavedSecretReferencesV1(sources: readonly MachineSetupV1[]): readonly SavedSecretReferenceV1[] {
  return sources.flatMap(({ scripts, secretRefs }) => scripts?.some(script => script.body) && secretRefs
    ? listSecretReferenceOverlayV1BindingNames(secretRefs).flatMap(name => {
      const reference = readSecretReferenceOverlayV1Reference(secretRefs, name);
      return reference ? [reference] : [];
    }) : []);
}

export function hasUnsupportedMachineSetupScriptCheckV1(sources: readonly MachineSetupV1[]): boolean {
  return sources.some(setup => setup.scripts?.some(script => script.body && script.check?.requiredFacts?.length));
}

/** Private setup executes on the new computer; an App needs a deployment at its Home. */
export function readPrivateCreationSetupRefusalV1(setup: MachineSetupV1 | undefined): 'machine_setup_app_preparation_unavailable' | null {
  return setup?.items?.some(item => item.kind === 'app') ? 'machine_setup_app_preparation_unavailable' : null;
}

/** Partition the whole-item prefix already selected by the preparation owner. */
export function splitMachineSetupForPreparationV1(setup: MachineSetupV1, bakedItemCount: number): Readonly<{
  bakedSetup?: MachineSetupV1;
  deferredSetup?: MachineSetupV1;
}> {
  const { items, ...remaining } = setup;
  const deferredItems = items?.slice(bakedItemCount);
  const deferredSetup = { ...remaining, ...(deferredItems?.length ? { items: deferredItems } : {}) };
  return {
    ...(bakedItemCount ? { bakedSetup: { items: items!.slice(0, bakedItemCount) } } : {}),
    ...(Object.keys(deferredSetup).length ? { deferredSetup } : {}),
  };
}

const setupShape = {
  toolchain: z.optional(z.strictObject({ adapterId: z.string().check(z.trim(), z.minLength(1)), config: z.string() })),
  items: z.optional(z.array(MachinePresetItemV1Schema)),
  scripts: z.optional(z.array(MachineSetupScriptV1Schema)),
  secretRefs: z.optional(SecretReferenceOverlayV1Schema),
};

export const MachineSetupV1Schema: z.ZodMiniType<MachineSetupV1> = defineStoredReadProjection(
  lazyZodSchema(() => z.strictObject(setupShape)),
  // Stored reads drop unknown fields. Refuse the retired script fields so an
  // old record cannot be reopened as a setup with its script silently lost.
  () => createStoredReadSchema(z.strictObject({
    ...setupShape,
    setupScript: z.optional(z.never()),
    setupScriptAffects: z.optional(z.never()),
    setupScriptCheck: z.optional(z.never()),
  })),
);
export const MachineSetupV1ReadSchema = createStoredReadSchema(MachineSetupV1Schema);

/** Snapshot-only union, shared by capture and native preparation; never resolves values. */
export function mergeMachineSetupsV1(setups: readonly MachineSetupV1[]):
  Readonly<{ ok: true; setup: MachineSetupV1 }>
  | Readonly<{ ok: false; errorCode: 'machine_setup_conflict'; error: 'machine_setup_conflict' }> {
  const conflict = { ok: false, errorCode: 'machine_setup_conflict', error: 'machine_setup_conflict' } as const;
  let toolchain: MachineSetupV1['toolchain'];
  const bindings: NonNullable<MachineSetupV1['secretRefs']>['bindings'] = {};
  const items: MachinePresetItemV1[] = [];
  const byRecipe = new Map<string, MachinePresetItemV1>();
  const apps = new Set<string>();
  const agents = new Set<string>();
  const scripts: MachineSetupScriptV1[] = [];
  for (const setup of setups) {
    if (setup.toolchain) {
      if (toolchain && !sameStrictJsonValue(toolchain, setup.toolchain)) return conflict;
      toolchain = setup.toolchain;
    }
    for (const [name, binding] of Object.entries(setup.secretRefs?.bindings ?? {})) {
      if (bindings[name] && !sameStrictJsonValue(bindings[name], binding)) return conflict;
      bindings[name] = binding;
    }
    for (const item of setup.items ?? []) {
      if (item.kind === 'app') {
        const key = readMachineSetupAppIdentityV1(item) ?? createCanonicalJsonSigningInput(item);
        if (apps.has(key)) return conflict;
        apps.add(key);
      } else if (item.kind === 'agent') {
        const agentId = normalizeBundledAgentRoutingIdV1(item.agentId);
        if (agents.has(agentId)) continue;
        agents.add(agentId);
      } else {
        const key = readMachineSetupRecipeIdentityV1(item.selection.ref);
        const previous = byRecipe.get(key);
        if (previous) {
          if (!sameStrictJsonValue(previous, item)) return conflict;
          continue;
        }
        byRecipe.set(key, item);
      }
      items.push(item);
    }
    scripts.push(...setup.scripts ?? []);
  }
  return { ok: true, setup: {
    ...(toolchain ? { toolchain } : {}),
    ...(setups.some(setup => setup.items !== undefined) ? { items } : {}),
    ...(setups.some(setup => setup.scripts !== undefined) ? { scripts } : {}),
    ...(Object.keys(bindings).length ? { secretRefs: { v: 1, bindings } } : {}),
  } };
}
