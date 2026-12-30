import { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { MachineSetupPlanInputV1Schema, MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachineSetupObservationReasonV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupObservationReasonV1';
import { machineSetupSourceOriginKeyV1, machineSetupItemKeyV1, reviewMachineSetupSourceChangeV1, projectMachineSetupSourceChangeExecutionV1, areMachineSetupExclusionsBoundV1, isMachineSetupRecipeExcludedV1, MachineSetupSourceV1Schema, type getMachineSetupDesiredV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { mergeMachineSetupsV1, isMachineSetupRecipeItemV1, type MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import type { MachineSetupObservationV1 } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import { readMachineSetupAppOriginsV1, selectMachineSetupRecipeItemsV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PluginProjectedMachineRecipeEntryV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MachineFirewallClosureReviewV1Schema } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import { MachineRecipeTargetFactUnavailableErrorV1, type MachineRecipeTargetFactsV1, type MachineSetupStepObservationV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { MachineAdminAccessObservationV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { MachinePrivateNetworkObservationV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import { createMachineSetupNativeBackend, findMachineSetupBlockingObservationV1, machineSetupPlansRequireAdministratorV1,
  type MachineSetupNativeCommand, type MachineSetupNativeCommandResult } from '@happier-dev/cli-common/machineSetup';
import { readMachineSetupStepImpact } from './machineSetupImpacts';
import { projectMachineSetupReviewedSteps } from './setupOperationSnapshot';
import { readMachineSetupNativeImpact } from './machineSetupNativeEffects';
import { resolveMachineSetupRecipeProgramV1 } from './prepareMachineSetupPreparation';
import { captureMachineFirewallScope, readMachineDockerPublications } from './captureMachineFirewallScope';
import { prepareMachineRecipeProgramV1 } from './prepareMachineRecipeProgram';
import { canInspectMachineSetupRemovalRecipeV1, prepareMachineSetupRemovalsV1 } from './prepareMachineSetupRemovals';
import { readProtectedMachineFirewall } from './readProtectedMachineFirewall';
import type { MachineElevationDependencies } from '../adminAccess/runElevatedEffect';
import { readMachineSetupSessionRefreshRequirement, type DaemonGroupRefreshNative } from '@/daemon/service/userManagerGroups';
import { createRailpackArchiveEffects } from './railpackArchiveEffects';
import { createCoderPackageEffects } from './coderPackageEffects';
import { createCloudflaredArchiveEffects } from './cloudflaredArchiveEffects';

// Native planning consumes locally opened copies. The Action owner projects
// their opaque identities only after the complete local review has finished.
function extendLocalSources<T extends z.ZodMiniObject, U extends z.core.$ZodLooseShape>(schema: T, shape: U) {
  // Local opened sources intentionally broaden the wire identity carrier while
  // retaining every non-source refinement from the canonical Action schema.
  return z.core.util.safeExtend(schema, shape) as z.ZodMiniObject<z.core.util.Extend<T['shape'], U>, T['_zod']['config']>;
}
export const MachineSetupLocalPlanInputV1Schema = extendLocalSources(MachineSetupPlanInputV1Schema,
  { sources: z.optional(MachineSetupSourceV1Schema) });
const MachineSetupLocalPlanResultV1Schema = extendLocalSources(MachineSetupPlanResultV1Schema,
  { sources: MachineSetupSourceV1Schema });
export type MachineSetupLocalPlanInputV1 = z.infer<typeof MachineSetupLocalPlanInputV1Schema>;
export type MachineSetupLocalPlanResultV1 = z.infer<typeof MachineSetupLocalPlanResultV1Schema>;

/** Docker's own forwarder holds a container's port, so the container says who uses it.
 * The daemon asks its Docker; root does not know a rootless one. */
async function nameContainerPorts(observation: MachineSetupStepObservationV1,
  options: Readonly<{ runNative?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>; signal?: AbortSignal }>): Promise<MachineSetupStepObservationV1> {
  const review = MachineFirewallClosureReviewV1Schema.safeParse(observation.facts.firewallClosure);
  if (!review.success) return observation;
  const publications = await readMachineDockerPublications({ run: options.runNative, signal: options.signal });
  if (!publications?.length) return observation;
  const named = (list: typeof review.data.closes) => list.map(port => {
    const publication = publications.find(item => item.protocol === port.protocol && item.hostPort === port.port);
    const name = publication?.composeService ?? publication?.containerName;
    return name ? { ...port, name } : port;
  });
  return { ...observation, facts: { ...observation.facts,
    firewallClosure: { staysOpen: named(review.data.staysOpen), closes: named(review.data.closes) } } };
}

export function createReviewedMachineSetupBackend(params: Readonly<{
  machineId: string;
  desiredRevision: number;
  firewallObservation?: Readonly<{ requestId: string; elevation: () => MachineElevationDependencies }>;
  signal?: AbortSignal;
  runNative?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>;
}>) {
  const native = createMachineSetupNativeBackend({ ...(params.signal ? { signal: params.signal } : {}),
    ...(params.runNative ? { run: params.runNative } : {}), railpackArchive: createRailpackArchiveEffects({ signal: params.signal }),
    cloudflaredArchive: createCloudflaredArchiveEffects({ signal: params.signal }),
    coderPackage: createCoderPackageEffects({ signal: params.signal, run: params.runNative }) });
  const firewall = params.firewallObservation;
  return { ...native, async observe(step: Parameters<typeof native.observe>[0]): ReturnType<typeof native.observe> {
    if (step.kind !== 'firewall') return native.observe(step);
    if (!firewall) return process.geteuid?.() === 0 ? native.observe(step)
      : { stepId: step.id, status: 'unavailable', reason: 'needs_admin_to_check', facts: {} };
    const result = await readProtectedMachineFirewall({ machineId: params.machineId, requestId: firewall.requestId,
      signal: params.signal, basis: { kind: 'setup', machineId: params.machineId, desiredRevision: params.desiredRevision },
      step, allowPrompt: false }, firewall.elevation());
    params.signal?.throwIfAborted();
    if (result.outcome === 'checked' && result.plan.nativeFacts[0]?.stepId === step.id) return nameContainerPorts(result.plan.nativeFacts[0], params);
    const needsAdministrator = result.outcome === 'not_applied'
      && (result.reasonCode === 'not_preauthorized' || result.reasonCode === 'mode_none');
    return { stepId: step.id, status: 'unavailable', reason: needsAdministrator ? 'needs_admin_to_check' : 'required_fact_unavailable', facts: {} };
  } };
}

/** Saved-copy reads stay inert; newly selected declarations use the native observer. */
export async function prepareMachineSetupPlanV1(params: Readonly<{
  input: MachineSetupLocalPlanInputV1;
  installationId?: string;
  onCredentialSelection?: Parameters<typeof prepareMachineRecipeProgramV1>[0]['onCredentialSelection'];
  current: Awaited<ReturnType<typeof getMachineSetupDesiredV1>>;
  observation?: MachineSetupObservationV1;
  candidate?: Readonly<{ index: number; mode: 'update' | 'recovery' }>;
  /** Receiving Apply reuses its prepared changed operands. */
  executionSources?: readonly MachineSetupV1[];
  readRecipes?: () => Promise<readonly PluginProjectedMachineRecipeEntryV1[] | undefined>;
  reviewAffectedServices?: (serviceIds: readonly string[]) => Promise<ActionExecuteFailure | undefined>;
  readAdminAccessObservation?: () => Promise<Pick<MachineAdminAccessObservationV1, 'daemonUsername' | 'daemonPrimaryGroup'>>;
  firewallObservation?: Readonly<{ requestId: string; elevation: () => MachineElevationDependencies }>;
  privateNetworks?: readonly MachinePrivateNetworkObservationV1[];
  signal?: AbortSignal;
  runNative?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>;
  groupRefreshNative?: DaemonGroupRefreshNative;
}>): Promise<MachineSetupLocalPlanResultV1 | ActionExecuteFailure> {
  const fail = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
  const { input } = params;
  const current = params.current;
  if (current.status !== 'ready') return { ok: false, errorCode: `machine_setup_content_${current.status}`,
    error: `machine_setup_content_${current.status}` };
  const change = input.sources !== undefined || input.removeItemKeys !== undefined
    ? reviewMachineSetupSourceChangeV1({ currentSources: current.policy.sources, currentSourceFacts: current.policy.sourceFacts,
      proposedSources: input.sources ?? current.policy.sources,
      ...(input.removeItemKeys === undefined ? {} : { removeItemKeys: input.removeItemKeys }) }) : undefined;
  if (change && !change.ok) return change;
  const sources = change?.sources ?? current.policy.sources;
  const exclusions = input.exclusions ?? (change
    ? current.policy.exclusions.filter(exclusion => areMachineSetupExclusionsBoundV1(
      sources.map(source => source.setup), [exclusion]))
    : current.policy.exclusions);
  const reviewing = input.sources !== undefined || input.exclusions !== undefined || input.mode !== undefined
    || input.removeItemKeys !== undefined;
  if (reviewing && !areMachineSetupExclusionsBoundV1(sources.map(source => source.setup), exclusions)) return fail('invalid_parameters');
  let executionSources: readonly MachineSetupV1[] | undefined;
  if (reviewing) {
    const merged = mergeMachineSetupsV1(sources.map(source => source.setup));
    if (!merged.ok) return merged;
    if (params.executionSources) executionSources = params.executionSources;
    else {
      const execution = projectMachineSetupSourceChangeExecutionV1(current.policy.sources, sources,
        merged.setup, current.policy.exclusions, { currentSourceFacts: current.policy.sourceFacts,
          mode: params.candidate?.mode ?? (input.removeItemKeys !== undefined ? 'update' : 'recovery'),
          candidateSourceIndex: params.candidate?.index });
      if (!execution.ok) return execution;
      executionSources = execution.sources;
    }
  }
  // Retention belongs to an exact item in the same canonical source identity,
  // not the whole source. Adding B must not recertify a retained unavailable A.
  const savedByOrigin = input.sources !== undefined || input.removeItemKeys !== undefined
    ? new Map(current.policy.sources.map(source => [machineSetupSourceOriginKeyV1(source),
      new Set((source.setup.items ?? []).flatMap(item => isMachineSetupRecipeItemV1(item) ? [machineSetupItemKeyV1(item)] : []))])) : undefined;
  const defaultKept = new Set(change?.detached.filter(entry => !entry.selected).map(entry => entry.itemKey));
  const recipeItems = selectMachineSetupRecipeItemsV1(sources.map(source => source.setup), exclusions, executionSources);
  const proposed = (input.mode !== undefined || input.sources !== undefined ? recipeItems : []).map(entry => {
    const source = sources[entry.sourceIndex]!;
    const key = machineSetupItemKeyV1(entry.item);
    return { ...entry, retained: !isMachineSetupRecipeExcludedV1(entry.item.selection.ref, current.policy.exclusions)
      && (savedByOrigin?.get(machineSetupSourceOriginKeyV1(source))?.has(key) === true
        || source.kind === 'direct' && defaultKept.has(key)) };
  });
  const selected = proposed.filter(entry => !entry.retained || input.mode !== undefined && entry.execute);
  const executing = new Set(recipeItems.filter(entry => entry.execute).map(entry => `${entry.sourceIndex}:${entry.itemIndex}`));
  const support: MachineSetupLocalPlanResultV1['support'] = sources.flatMap((source, sourceIndex) =>
    (source.setup.items ?? []).flatMap((item, itemIndex) => isMachineSetupRecipeItemV1(item)
      && !executing.has(`${sourceIndex}:${itemIndex}`)
      ? [] : [{ sourceIndex, itemIndex, status: 'unverifiable', reason: 'required_fact_unavailable' }]));
  const recipePlans: NonNullable<MachineSetupLocalPlanResultV1['recipePlans']> = [];
  let targetFacts: Promise<MachineRecipeTargetFactsV1> | undefined;
  const readTargetFacts = () => targetFacts ??= (async () => {
    // Reached bindings in setup and removal share one unprivileged P10 identity read.
    let observation: Awaited<ReturnType<NonNullable<typeof params.readAdminAccessObservation>>> | undefined;
    try { observation = await params.readAdminAccessObservation?.(); }
    catch { throw new MachineRecipeTargetFactUnavailableErrorV1(); }
    params.signal?.throwIfAborted();
    return { 'daemon.primaryGroup': observation?.daemonPrimaryGroup ?? null,
      'daemon.username': observation?.daemonUsername ?? null };
  })();
  const savedCandidateChecks = (input.candidateCheckRecipes ?? []).map(selection => ({
    selection, saved: recipeItems.find(({ item, execute }) => execute
      && item.selection.ref.pluginId === selection.ref.pluginId && item.selection.ref.recipeId === selection.ref.recipeId),
  }));
  const pendingCandidateChecks = savedCandidateChecks.flatMap(({ selection, saved }) => saved ? [] : [selection]);
  const backend = createReviewedMachineSetupBackend({ ...params, machineId: input.machineId, desiredRevision: current.policy.revision });
  let recipes: readonly PluginProjectedMachineRecipeEntryV1[] | undefined;
  const needsCatalog = selected.length > 0 || pendingCandidateChecks.length > 0;
  if (needsCatalog || change?.detached.some(entry => canInspectMachineSetupRemovalRecipeV1(entry, exclusions))) {
    try { recipes = await params.readRecipes?.(); }
    catch { if (needsCatalog) return fail('machine_recipe_unavailable'); }
    if (!recipes && needsCatalog) return fail('machine_recipe_unavailable');
    recipes ??= [];
    for (const { item } of selected) {
      const resolved = resolveMachineSetupRecipeProgramV1(item, recipes);
      if (!resolved.ok) return resolved;
    }
    for (const selection of pendingCandidateChecks) {
      const resolved = resolveMachineSetupRecipeProgramV1({ kind: 'setupRecipe', selection }, recipes);
      if (!resolved.ok) return resolved;
    }
  }
  const summarizeRecipePlanSupport = (plan: NonNullable<Awaited<ReturnType<typeof prepareMachineRecipeProgramV1>>>) => {
    const blocked = findMachineSetupBlockingObservationV1(plan);
    const reason = blocked ? MachineSetupObservationReasonV1Schema.safeParse(blocked.reason) : undefined;
    const status = blocked?.status ?? (plan.nativeFacts.some(fact => fact.status === 'drifted') ? 'drifted' as const : 'satisfied' as const);
    return {
      status,
      ...(blocked ? {
        reason: reason?.success ? reason.data : 'required_fact_unavailable' as const,
        ...(typeof blocked.facts.requiredFact === 'string' && blocked.facts.requiredFact.trim()
          ? { requiredFact: blocked.facts.requiredFact } : {}),
      } : {}),
    };
  };
  let candidateCheckSupport: MachineSetupLocalPlanResultV1['candidateCheckSupport'];
  let removals: Awaited<ReturnType<typeof prepareMachineSetupRemovalsV1>> | undefined;
  const candidateCredentialSelections: Parameters<NonNullable<typeof params.onCredentialSelection>>[0][] = [];
  const executable = recipes
    ? proposed.flatMap(entry => {
      if (!entry.execute) return [];
      const resolved = resolveMachineSetupRecipeProgramV1(entry.item, recipes!);
      return resolved.ok ? [{ ...entry, recipe: resolved.program.recipe }] : [];
    })
    : [];
  const readFirewallScope = () => captureMachineFirewallScope(
    params.privateNetworks?.filter(network => network.state === 'ready') ?? [],
    { ...(params.runNative ? { run: params.runNative } : {}), ...(params.signal ? { signal: params.signal } : {}) });
  const [executableOutcomes, candidateOutcomes, removalsOutcome] = await Promise.all([
    Promise.all(executable.map(async ({ item, sourceIndex, itemIndex, retained, recipe }) => {
      try {
        const plan = await prepareMachineRecipeProgramV1({ machineId: input.machineId,
          ...(params.installationId ? { installationId: params.installationId } : {}),
          ...(params.onCredentialSelection ? { onCredentialSelection: params.onCredentialSelection } : {}),
          desiredRevision: current.policy.revision, selection: item.selection, recipe, program: 'steps',
          backend, readTargetFacts, readFirewallScope, ...(params.signal ? { signal: params.signal } : {}) });
        if (!plan) return { ok: false as const, refusal: fail('machine_recipe_unavailable') };
        return { ok: true as const, entry: { sourceIndex, itemIndex, plan } };
      } catch (error) {
        if (params.signal?.aborted) return { ok: false as const, refusal: fail('cancelled') };
        if (error instanceof MachineRecipeTargetFactUnavailableErrorV1) return { ok: false as const, refusal: fail(error.code) };
        if (error && typeof error === 'object' && 'code' in error && error.code === 'invalid_machine_recipe_inputs') {
          if (retained) return { ok: true as const, entry: null };
          return { ok: false as const, refusal: fail(error.code) };
        }
        if (error && typeof error === 'object' && 'code' in error && error.code === 'plugin_exec_termination_incomplete') {
          return { ok: false as const, refusal: fail(error.code) };
        }
        return { ok: false as const, refusal: fail('machine_recipe_native_unavailable') };
      }
    })),
    recipes && pendingCandidateChecks.length > 0
      ? Promise.all(pendingCandidateChecks.map(async selection => {
        const resolved = resolveMachineSetupRecipeProgramV1({ kind: 'setupRecipe', selection }, recipes!);
        if (!resolved.ok) return { ok: false as const, refusal: resolved };
        try {
          const plan = await prepareMachineRecipeProgramV1({ machineId: input.machineId,
            ...(params.installationId ? { installationId: params.installationId } : {}),
            ...(params.onCredentialSelection ? { onCredentialSelection: selectedCredential => { candidateCredentialSelections.push(selectedCredential); } } : {}),
            desiredRevision: current.policy.revision, selection, recipe: resolved.program.recipe, program: 'steps',
            backend, readTargetFacts, readFirewallScope, ...(params.signal ? { signal: params.signal } : {}) });
          if (!plan) return { ok: false as const, refusal: fail('machine_recipe_unavailable') };
          return { ok: true as const, entry: { ref: selection.ref, ...summarizeRecipePlanSupport(plan) } };
        } catch (error) {
          if (params.signal?.aborted) return { ok: false as const, refusal: fail('cancelled') };
          if (error instanceof MachineRecipeTargetFactUnavailableErrorV1) return { ok: false as const, refusal: fail(error.code) };
          if (error && typeof error === 'object' && 'code' in error
            && (error.code === 'invalid_machine_recipe_inputs' || error.code === 'plugin_exec_termination_incomplete')) {
            return { ok: false as const, refusal: fail(error.code) };
          }
          return { ok: false as const, refusal: fail('machine_recipe_native_unavailable') };
        }
      }))
      : Promise.resolve(undefined),
    change && (change.detached.length || input.removeItemKeys !== undefined)
      ? (async () => {
        try {
          const result = await prepareMachineSetupRemovalsV1({ machineId: input.machineId,
            desiredRevision: current.policy.revision, detached: change.detached, recipes: recipes ?? [], exclusions,
            backend, readTargetFacts, ...(params.signal ? { signal: params.signal } : {}) });
          return { ok: true as const, result };
        } catch (error) {
          if (params.signal?.aborted) return { ok: false as const, refusal: fail('cancelled') };
          if (error instanceof MachineRecipeTargetFactUnavailableErrorV1) return { ok: false as const, refusal: fail(error.code) };
          if (error && typeof error === 'object' && 'code' in error && error.code === 'plugin_exec_termination_incomplete') {
            return { ok: false as const, refusal: fail(error.code) };
          }
          return { ok: false as const, refusal: fail('machine_recipe_native_unavailable') };
        }
      })()
      : Promise.resolve(undefined),
  ]);
  for (const outcome of executableOutcomes) {
    if (!outcome.ok) return outcome.refusal;
    if (outcome.entry) recipePlans.push(outcome.entry);
  }
  if (candidateOutcomes) {
    for (const selectedCredential of candidateCredentialSelections) params.onCredentialSelection?.(selectedCredential);
    const results: NonNullable<MachineSetupLocalPlanResultV1['candidateCheckSupport']> = [];
    for (const outcome of candidateOutcomes) {
      if (!outcome.ok) return outcome.refusal;
      results.push(outcome.entry);
    }
    candidateCheckSupport = results;
  }
  if (removalsOutcome) {
    if (!removalsOutcome.ok) return removalsOutcome.refusal;
    if (!removalsOutcome.result.ok) return removalsOutcome.result;
    removals = removalsOutcome.result;
  }
  const selectedEntries = [...(removals?.ok ? removals.removalPlans : []), ...recipePlans];
  const selectedPlans = selectedEntries.map(entry => entry.plan);
  const executingSetups = executionSources ?? sources.map(source => source.setup);
  if (input.mode === 'effects' && params.reviewAffectedServices) {
    const { serviceIds } = readMachineSetupNativeImpact({
      scripts: executingSetups.flatMap(setup => setup.scripts ?? []), plans: selectedPlans,
    });
    if (serviceIds.length) {
      const refusal = await params.reviewAffectedServices(serviceIds);
      if (refusal) return refusal;
    }
  }
  const requiresSessionRefresh = input.mode
    ? await readMachineSetupSessionRefreshRequirement(selectedPlans, params.groupRefreshNative) : undefined;
  const supportByKey = new Map(support.map(entry => [`${entry.sourceIndex}:${entry.itemIndex}`, entry] as const));
  for (const { sourceIndex, itemIndex, plan } of recipePlans) {
    const summary = summarizeRecipePlanSupport(plan);
    const entry = supportByKey.get(`${sourceIndex}:${itemIndex}`)!;
    entry.status = summary.status;
    if (summary.reason) entry.reason = summary.reason;
    else delete entry.reason;
    if (summary.requiredFact) entry.requiredFact = summary.requiredFact;
    else delete entry.requiredFact;
  }
  if (!reviewing && params.observation?.desiredRevision === current.policy.revision) {
    for (const entry of support) {
      const item = sources[entry.sourceIndex]?.setup.items?.[entry.itemIndex];
      if (!item || !isMachineSetupRecipeItemV1(item)) continue;
      const observed = params.observation.recipes.find(recipe => sameStrictJsonValue(recipe.ref, item.selection.ref));
      if (!observed) continue;
      entry.status = observed.status;
      if (observed.reason) entry.reason = observed.reason;
      else delete entry.reason;
    }
  }
  for (const { selection, saved } of savedCandidateChecks) {
    if (!saved) continue;
    const entry = supportByKey.get(`${saved.sourceIndex}:${saved.itemIndex}`);
    if (!entry) continue;
    const { status, reason, requiredFact } = entry;
    (candidateCheckSupport ??= []).push({ ref: selection.ref, status,
      ...(reason ? { reason } : {}), ...(requiredFact ? { requiredFact } : {}) });
  }
  const review = input.mode ? (() => {
    const unsupportedScriptCheck = executingSetups.some(setup => setup.scripts?.some(script => script.body && script.check?.requiredFacts?.length));
    const incomplete = support.some(entry => entry.status === 'unsupported' || entry.status === 'unavailable' || entry.status === 'unverifiable')
      || support.length !== recipePlans.length || unsupportedScriptCheck;
    let possible = requiresSessionRefresh !== undefined;
    let unknown = incomplete;
    for (const setup of executingSetups) {
      if (setup.toolchain) unknown = true;
      for (const script of setup.scripts ?? []) if (script.body) {
        // The native preflight cannot yet interpret these declared facts.
        if (script.check?.requiredFacts?.length) continue;
        const impact = script.affects ?? 'none';
        if (impact !== 'none') possible = true;
        // A free-form script is not a declaration of all its host effects.
        else unknown = true;
      }
    }
    for (const plan of selectedPlans) {
      for (const [stepIndex, step] of plan.steps.entries()) {
        const impact = readMachineSetupStepImpact(step);
        if (impact && impact !== 'none') possible = true;
        const observation = plan.nativeFacts[stepIndex];
        if (observation?.status !== 'satisfied' && impact !== 'none') unknown = true;
      }
    }
    return { target: { homeId: input.homeId, machineId: input.machineId },
      // This is the execution owner's existing gate, not an OS/user guess.
      administratorRequired: machineSetupPlansRequireAdministratorV1(selectedPlans) ? true : incomplete ? null : false,
      ...(input.mode === 'effects' ? {
        steps: projectMachineSetupReviewedSteps(selectedPlans, executingSetups.flatMap(setup => setup.scripts ?? [])),
      } : {}),
      // Every script this Plan runs, by source address, so Review shows exactly what Apply executes.
      ...(params.candidate === undefined && input.mode !== 'effects' ? {} : { presetUpdateEffects: {
        toolchain: executingSetups.some(setup => setup.toolchain !== undefined),
        scripts: executingSetups.flatMap((setup, sourceIndex) => (setup.scripts ?? [])
          .flatMap((script, scriptIndex) => script.body ? [{ sourceIndex, scriptIndex }] : [])),
      } }),
      ...(requiresSessionRefresh ? { requiresSessionRefresh } : {}),
      downtime: possible ? 'possible' as const : unknown ? 'unknown' as const : 'none' as const };
  })() : undefined;
  // Reuse this Plan's admitted declaration read. Labels never create catalog
  // demand or turn retained/excluded/unavailable recipes into admission work.
  const reviewedRefs = new Set([
    ...sources.flatMap(source => (source.setup.items ?? []).flatMap(item => isMachineSetupRecipeItemV1(item) ? [item.selection.ref] : [])),
    ...(change?.detached ?? []).map(entry => entry.item.selection.ref),
  ].map(ref => JSON.stringify([ref.pluginId, ref.recipeId, ref.revision])));
  const recipeTitles = recipes?.filter(entry => reviewedRefs.has(JSON.stringify([
    entry.pluginId, entry.definition.id, entry.definition.revision,
  ]))).map(entry => ({ ref: { pluginId: entry.pluginId, recipeId: entry.definition.id, revision: entry.definition.revision },
    title: entry.definition.title }));
  return { desiredRevision: current.policy.revision,
    sources, exclusions, ...(current.policy.sourceFacts ? { sourceFacts: current.policy.sourceFacts } : {}),
    ...(sources.some(source => source.setup.items?.some(item => item.kind === 'app'))
      ? { appOrigins: readMachineSetupAppOriginsV1(current.policy.sources, sources) } : {}),
    ...(input.removeItemKeys === undefined ? {} : { removeItemKeys: input.removeItemKeys }),
    ...(removals?.ok ? { removalOffers: [...removals.removalOffers], removalPlans: [...removals.removalPlans] } : {}),
    ...(recipeTitles === undefined ? {} : { recipeTitles }),
    support, ...(candidateCheckSupport === undefined ? {} : { candidateCheckSupport }),
    ...(input.mode !== undefined || recipePlans.length ? { recipePlans } : {}),
    ...(review ? { review } : {}),
  };
}
