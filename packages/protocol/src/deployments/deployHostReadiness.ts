import { isMachineSetupRecipeItemV1, type MachinePresetItemV1 } from '../machines/managed/machineSetupV1.js';
import type { MachineSetupApplyInputV1, MachineSetupCombinedPlanResultV1, MachineSetupPlanInputV1, MachineSetupPlanResultV1 } from '../machines/managed/actionsV1.js';
import { DOCKER_ENGINE_RECIPE_REF_V1 } from '../machines/setup/machineRecipeReferenceV1.js';

/**
 * The Docker host software a Machine needs before it runs a Compose Environment: the bundled recipe's own
 * selection (the protocol's `DOCKER_ENGINE_RECIPE_REF_V1`, which the recipes plugin declares), planned by the existing Machine setup Plan.
 */
export const DEPLOY_HOST_DOCKER_ITEM = { kind: 'softwareRecipe', selection: {
  ref: DOCKER_ENGINE_RECIPE_REF_V1, inputs: {},
} } as const satisfies MachinePresetItemV1;

// An empty daemonConfig preserves existing settings. Check mode only runs recipe checks.
export const DEPLOY_HOST_DOCKER_CHECK_SELECTION = {
  ...DEPLOY_HOST_DOCKER_ITEM.selection,
  inputs: { daemonConfig: {} },
} as const;

export type DeployHostReadiness = 'ready' | 'needsSetup' | 'unknown';

/**
 * What the Plan says about this Machine's Docker recipe: `satisfied` passes its checks, `drifted` needs setup.
 * Anything else (unchecked, unsupported, a failed Plan) stays unknown, never ready.
 */
type HostPlan = MachineSetupCombinedPlanResultV1 | Readonly<{ ok: false }> | Readonly<{
  ok: true; input: MachineSetupApplyInputV1;
  facts: readonly Readonly<{ machineId: string; support: MachineSetupPlanResultV1['support'] }>[];
}>;

export function readDeployHostRecipe(result: HostPlan, machineId: string) {
  let plan: Pick<MachineSetupPlanResultV1, 'sources' | 'support'> | undefined;
  if ('ok' in result) {
    if (!result.ok) return undefined;
    const target = ('targets' in result.input ? result.input.targets : [result.input]).find(entry => entry.machineId === machineId);
    const facts = result.facts.find(entry => entry.machineId === machineId);
    if (target && facts) plan = { sources: target.sources, support: facts.support };
  } else {
    const target = result.targets.find(entry => entry.machineId === machineId);
    if (target && 'plan' in target) plan = target.plan;
  }
  if (!plan) return undefined;
  const { sources, support } = plan;
  return support.flatMap(row => {
    const source = sources[row.sourceIndex];
    const item = source && source.kind !== 'accountPresetOpaque' ? source.setup.items?.[row.itemIndex] : undefined;
    return item && isMachineSetupRecipeItemV1(item) && item.selection.ref.pluginId === DEPLOY_HOST_DOCKER_ITEM.selection.ref.pluginId
      && item.selection.ref.recipeId === DEPLOY_HOST_DOCKER_ITEM.selection.ref.recipeId ? [{ item, status: row.status }] : [];
  })[0];
}

function readDeployHostCandidateStatus(result: HostPlan, machineId: string) {
  if ('ok' in result) return undefined;
  const target = result.targets.find(entry => entry.machineId === machineId);
  if (!target || !('plan' in target)) return undefined;
  return target.plan.candidateCheckSupport?.find(row =>
    row.ref.pluginId === DEPLOY_HOST_DOCKER_ITEM.selection.ref.pluginId
    && row.ref.recipeId === DEPLOY_HOST_DOCKER_ITEM.selection.ref.recipeId)?.status;
}

/** Observe saved setup plus Docker host readiness in one Plan pass when absent from saved setup. */
export function buildDeployHostObserveTargetV1(
  target: Readonly<{ homeId: string; machineId: string }>,
): MachineSetupPlanInputV1 {
  return { ...target, candidateCheckRecipes: [DEPLOY_HOST_DOCKER_CHECK_SELECTION] };
}

/** Observe Docker installed outside Machine Setup without proposing a change to saved setup. */
export function buildDeployHostCheckTargetV1(
  result: MachineSetupCombinedPlanResultV1,
  target: Readonly<{ homeId: string; machineId: string }>,
): MachineSetupPlanInputV1 | undefined {
  const observed = result.targets.find(row => row.homeId === target.homeId && row.machineId === target.machineId);
  if (!observed || !('plan' in observed)
    || readDeployHostRecipe(result, target.machineId)
    || readDeployHostCandidateStatus(result, target.machineId)) return undefined;
  const candidate = { ...DEPLOY_HOST_DOCKER_ITEM, selection: DEPLOY_HOST_DOCKER_CHECK_SELECTION };
  return { ...target, mode: 'check', sources: observed.plan.sources.map(source => source.kind === 'direct'
    ? { ...source, setup: { ...source.setup, items: [...source.setup.items ?? [], candidate] } }
    : source) };
}

export function readDeployHostReadiness(result: HostPlan, machineId: string): DeployHostReadiness {
  const status = readDeployHostRecipe(result, machineId)?.status ?? readDeployHostCandidateStatus(result, machineId);
  return status === 'satisfied' ? 'ready' : status === 'drifted' ? 'needsSetup' : 'unknown';
}
