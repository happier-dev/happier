import os from 'node:os';
import { evaluateInputPredicate } from '@happier-dev/protocol/inputs';
import {
  MachineRecipeTargetFactUnavailableErrorV1, resolveMachineRecipeStepInputsV1, isMachineRecipeImageTargetFactV1,
  resolveMachineRecipeCredentialSelectionV1,
  type MachineRecipeV1, type MachineRecipeCheckV1, type MachineRecipeStepV1,
  type MachineRecipeTargetFactsV1, type MachineRecipeSelectionV1, type MachineSetupStepObservationV1,
  type MachineSetupEffectPlanV1, type MachineSetupPreparationBasisV1, type MachineSetupBoundTargetBasisV1,
} from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { createMachineSetupEffectPlan, isMachineSetupPackageUnavailableV1,
  isMachineSetupPackageManagerUnavailableV1, type MachineSetupBackend } from '@happier-dev/cli-common/machineSetup';
import type { AccessProviderSelectionV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import type { MachineCaddyFirewallObservationInputV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import { machineConnectorCredentialFilePath as credentialFilePath } from '@happier-dev/cli-common/machineSetup/credentialFile';

function readRemovalFootprint(recipe: MachineRecipeV1, inputs: unknown, targetFacts: MachineRecipeTargetFactsV1 | undefined,
  steps: readonly MachineRecipeStepV1[]): string[] | undefined {
  // Package selection and recipes with opaque or conditional removal keep their
  // existing presence logic. Resolving operands here requires no native effects.
  if (!recipe.removeSteps?.length || recipe.removeSteps.some(step => step.when?.length)) return undefined;
  let removals: MachineRecipeStepV1[];
  try { removals = recipe.removeSteps.map(step => resolveMachineRecipeStepInputsV1(step, inputs, targetFacts)); }
  catch { return undefined; }
  const handlers = new Set(removals.flatMap(step => step.kind === 'file' && step.onChange ? [step.onChange.serviceStepId] : []));
  const footprint = new Set<string>();
  for (const removal of removals) {
    const target = steps.find(step => {
      if (removal.kind === 'file' && removal.state === 'absent') {
        return step.kind === 'file' && step.state !== 'absent' && step.path === removal.path;
      }
      if (removal.kind === 'user' && removal.state === 'absent') {
        return step.kind === 'user' && step.state !== 'absent' && step.username === removal.username;
      }
      if (removal.kind === 'serviceUnit') return step.kind === 'serviceUnit' && step.unit === removal.unit;
      if (removal.kind === 'command' && 'kind' in removal.check && removal.check.kind === 'audit' && removal.check.state === 'absent') {
        const { rules } = removal.check;
        if (step.kind !== 'command' || !('kind' in step.check) || step.check.kind !== 'audit' || step.check.state === 'absent') return false;
        const setupRules = step.check.rules;
        return rules.every(rule => setupRules.includes(rule));
      }
      return false;
    });
    if (!target) return undefined;
    if (removal.kind === 'serviceUnit' && target.kind === 'serviceUnit' && handlers.has(removal.id)
      && target.enabled === removal.enabled && target.running === removal.running) continue;
    footprint.add(target.id);
  }
  return footprint.size > 0 ? [...footprint] : undefined;
}

const PREPARE_IN_ORDER_CONCURRENCY = 6;
const CHECK_OBSERVE_CONCURRENCY = 8;

async function mapBounded<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: count }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!);
    }
  }));
  return results;
}

/** Settle overlap-eligible items through a bounded sliding window while yielding results in input order. */
export async function* prepareMachineSetupInOrder<T, R>(items: readonly T[], prepare: (item: T) => Promise<R>,
  options: Readonly<{
    signal?: AbortSignal | undefined;
    canOverlap?: (item: T) => boolean;
    isUnsettled?: (error: unknown) => boolean;
    maxConcurrency?: number;
  }>): AsyncGenerator<R> {
  const limit = Math.max(1, options.maxConcurrency ?? PREPARE_IN_ORDER_CONCURRENCY);
  const inFlight: Array<Promise<PromiseSettledResult<R>>> = [];
  let index = 0;
  const startItem = (item: T) => {
    inFlight.push(prepare(item).then(
      value => ({ status: 'fulfilled' as const, value }),
      reason => ({ status: 'rejected' as const, reason }),
    ));
  };
  const drainOnStop = async (firstRejection?: unknown): Promise<never | void> => {
    const remaining = await Promise.all(inFlight.splice(0));
    const allRejections: unknown[] = firstRejection !== undefined ? [firstRejection] : [];
    for (const outcome of remaining) {
      if (outcome.status === 'rejected') allRejections.push(outcome.reason);
    }
    // An unconfirmed native process exit must remain visible even if a sibling refused first.
    const unsettled = allRejections.find(reason => options.isUnsettled?.(reason));
    if (unsettled !== undefined) throw unsettled;
    if (allRejections.length > 0) throw allRejections[0];
  };
  while (index < items.length || inFlight.length > 0) {
    if (options.signal?.aborted) {
      if (inFlight.length > 0) await drainOnStop();
      return;
    }
    if (inFlight.length === 0 && index < items.length) {
      const first = items[index++]!;
      startItem(first);
      if (!options.canOverlap || options.canOverlap(first)) {
        while (inFlight.length < limit && index < items.length && !options.signal?.aborted
          && (!options.canOverlap || options.canOverlap(items[index]!))) {
          startItem(items[index++]!);
        }
      }
    }
    const head = inFlight.shift()!;
    const outcome = await head;
    if (outcome.status === 'rejected') {
      await drainOnStop(outcome.reason);
      return;
    }
    if (options.signal?.aborted) {
      if (inFlight.length > 0) await drainOnStop();
      return;
    }
    // Keep the overlap window full before yielding to the consumer if more overlap-eligible items follow.
    if (inFlight.length > 0) {
      while (inFlight.length < limit && index < items.length && !options.signal?.aborted
        && (!options.canOverlap || options.canOverlap(items[index]!))) {
        startItem(items[index++]!);
      }
    }
    yield outcome.value;
  }
}

/** Setup and declared removal share declaration expansion and native observation. */
export async function prepareMachineRecipeProgramV1(input: Readonly<{
  installationId?: string;
  onCredentialSelection?: (selection: AccessProviderSelectionV1) => void;
  recipe: MachineRecipeV1; program: 'steps' | 'removeSteps';
  backend: Pick<MachineSetupBackend, 'observe' | 'readTargetFacts'>;
  readTargetFacts?: () => Promise<MachineRecipeTargetFactsV1>;
  /** Turning the firewall on keeps the addresses Happier already serves; the host knows its networks and its own Docker. */
  readFirewallScope?: () => Promise<MachineCaddyFirewallObservationInputV1>;
  signal?: AbortSignal;
}> & (Readonly<{ basis: MachineSetupPreparationBasisV1 | MachineSetupBoundTargetBasisV1; machineId?: never; desiredRevision?: never }>
  | Readonly<{ basis?: never; machineId: string; desiredRevision: number }>)
  & (Readonly<{ selection: MachineRecipeSelectionV1; inputs?: never }>
  | Readonly<{ selection?: never; inputs: unknown }>)): Promise<MachineSetupEffectPlanV1 | undefined> {
  const recipeInputs = input.selection === undefined ? input.inputs : input.selection.inputs;
  const program = input.recipe[input.program];
  if (program === undefined) return undefined;
  const applicability = input.recipe.appliesWhen;
  const declarations = applicability && 'excludePlatforms' in applicability
    && applicability.excludePlatforms.some(platform => platform === os.platform()) ? [] : program;
  const invalidInputs = () => Object.assign(new Error('invalid_machine_recipe_inputs'), { code: 'invalid_machine_recipe_inputs' });
  const checksById = new Map<string, MachineRecipeCheckV1>();
  const factsByCheck = new Map<string, MachineSetupStepObservationV1>();
  const selectedCheckIds = new Set<string>();
  const steps: MachineRecipeStepV1[] = [];
  let targetFacts: MachineRecipeTargetFactsV1 | undefined = input.installationId
    ? { 'invocation.credentialFile': credentialFilePath(input.installationId) } : undefined;
  let daemonFactsRead = false;
  const resolve = async (declaration: NonNullable<typeof declarations>[number] | NonNullable<MachineRecipeV1['checks']>[number]) => {
    input.signal?.throwIfAborted();
    const credentialSelection = (() => {
      if (declaration.kind !== 'file' || declaration.content?.kind !== 'secretGrant'
        || !('credentialSelection' in declaration.content)) return undefined;
      try { return resolveMachineRecipeCredentialSelectionV1(declaration.content, recipeInputs); }
      catch { throw invalidInputs(); }
    })();
    if (credentialSelection && (!input.installationId || !input.machineId)) throw new MachineRecipeTargetFactUnavailableErrorV1('invocation.credentialFile');
    // Image preparation loads only the declaration compiler. Account/grant
    // services remain outside that graph unless an online recipe selects one.
    const credentialGrant = credentialSelection ? await (async () => {
      const [{ machineSecretGrantSubjectKey }, { reachabilityConnectorSubject }] = await Promise.all([
        import('@happier-dev/protocol/deployments/machineSecretGrantV1'), import('../reachability/prepareReachabilityJoinCredential'),
      ]);
      return machineSecretGrantSubjectKey(reachabilityConnectorSubject(credentialSelection,
        { machineId: input.machineId!, installationId: input.installationId! }));
    })() : undefined;
    const resolvedDeclaration = credentialSelection && declaration.kind === 'file'
      ? { ...declaration, content: { kind: 'secretGrant' as const, grantRef: credentialGrant! } }
      : declaration;
    const resolveCurrent = () => {
      try {
        return resolvedDeclaration.kind === 'kernel'
          ? resolveMachineRecipeStepInputsV1(resolvedDeclaration, recipeInputs, targetFacts)
          : resolveMachineRecipeStepInputsV1(resolvedDeclaration, recipeInputs, targetFacts);
      } catch (error) {
        if (error instanceof MachineRecipeTargetFactUnavailableErrorV1) throw error;
        throw invalidInputs();
      }
    };
    for (;;) {
      try {
        const resolved = resolveCurrent();
        if (credentialSelection) input.onCredentialSelection?.(credentialSelection);
        return resolved;
      }
      catch (error) {
        if (!(error instanceof MachineRecipeTargetFactUnavailableErrorV1) || !error.fact
          || targetFacts && error.fact in targetFacts) throw error;
        let acquired: MachineRecipeTargetFactsV1 | undefined;
        if (isMachineRecipeImageTargetFactV1(error.fact)) acquired = await input.backend.readTargetFacts?.([error.fact]);
        else if (!daemonFactsRead) {
          daemonFactsRead = true;
          acquired = await input.readTargetFacts?.();
        }
        if (!acquired || !(error.fact in acquired)) throw error;
        targetFacts = { ...targetFacts, ...acquired };
        input.signal?.throwIfAborted();
      }
    }
  };
  // Pre-observe guaranteed first native checks concurrently while preserving exact short-circuit semantics.
  const guaranteedFirstCheckIds: string[] = [];
  const seenGuaranteedCheckIds = new Set<string>();
  for (const declaration of declarations) {
    for (const condition of declaration.when ?? []) {
      if ('input' in condition) {
        if (!evaluateInputPredicate(condition.input, recipeInputs)) break;
        continue;
      }
      if (condition.ifInput && !evaluateInputPredicate(condition.ifInput, recipeInputs)) continue;
      if (!seenGuaranteedCheckIds.has(condition.checkId)) {
        seenGuaranteedCheckIds.add(condition.checkId);
        guaranteedFirstCheckIds.push(condition.checkId);
      }
      break;
    }
  }
  if (guaranteedFirstCheckIds.length > 1) {
    const resolvedGuaranteedChecks: MachineRecipeCheckV1[] = [];
    for (const checkId of guaranteedFirstCheckIds) {
      const authored = input.recipe.checks?.find(candidate => candidate.id === checkId);
      if (!authored) throw invalidInputs();
      const resolved = await resolve(authored);
      if (resolved.kind !== 'command' && resolved.kind !== 'package' && resolved.kind !== 'kernel') throw invalidInputs();
      checksById.set(resolved.id, resolved);
      resolvedGuaranteedChecks.push(resolved);
    }
    const observedChecks = await mapBounded(resolvedGuaranteedChecks, CHECK_OBSERVE_CONCURRENCY, async check => {
      input.signal?.throwIfAborted();
      return await input.backend.observe(check);
    });
    input.signal?.throwIfAborted();
    resolvedGuaranteedChecks.forEach((check, idx) => {
      factsByCheck.set(check.id, observedChecks[idx]!);
    });
  }
  for (const declaration of declarations) {
    let matches = true;
    const branchChecks = new Set<string>();
    for (const condition of declaration.when ?? []) {
      if ('input' in condition) {
        if (!evaluateInputPredicate(condition.input, recipeInputs)) { matches = false; break; }
        continue;
      }
      if (condition.ifInput && !evaluateInputPredicate(condition.ifInput, recipeInputs)) continue;
      let check = checksById.get(condition.checkId);
      if (!check) {
        const authored = input.recipe.checks?.find(candidate => candidate.id === condition.checkId);
        if (!authored) throw invalidInputs();
        const resolved = await resolve(authored);
        if (resolved.kind !== 'command' && resolved.kind !== 'package' && resolved.kind !== 'kernel') throw invalidInputs();
        check = resolved;
        checksById.set(check.id, check);
      }
      let fact = factsByCheck.get(check.id);
      if (!fact) {
        fact = await input.backend.observe(check);
        input.signal?.throwIfAborted();
        factsByCheck.set(check.id, fact);
      }
      branchChecks.add(check.id);
      const status = isMachineSetupPackageUnavailableV1(check, fact) ? 'packageUnavailable'
        : isMachineSetupPackageManagerUnavailableV1(check, fact) ? 'packageManagerUnavailable' : fact.status;
      if (!condition.status.some(expected => expected === status)) { matches = false; break; }
    }
    if (!matches) continue;
    const step = await resolve(declaration);
    if (step.kind === 'kernel') throw invalidInputs();
    const caddyObservation = step.kind === 'firewall' && step.operation !== 'remove' ? await input.readFirewallScope?.() : undefined;
    steps.push(step.kind === 'firewall' && caddyObservation && Object.values(caddyObservation).some(value => Array.isArray(value) ? value.length > 0 : value !== undefined)
      ? { ...step, caddyObservation } : step);
    for (const checkId of branchChecks) selectedCheckIds.add(checkId);
  }
  const checks = (input.recipe.checks ?? []).flatMap(check => {
    const resolved = checksById.get(check.id);
    return resolved ? [resolved] : [];
  });
  input.signal?.throwIfAborted();
  const nativeFacts: MachineSetupStepObservationV1[] = await Promise.all(steps.map(async step => {
    input.signal?.throwIfAborted();
    return await input.backend.observe(step);
  }));
  input.signal?.throwIfAborted();
  const firstPresenceStepIds = input.basis === undefined && input.program === 'steps'
    ? readRemovalFootprint(input.recipe, recipeInputs, targetFacts, steps) : undefined;
  return createMachineSetupEffectPlan({ basis: input.basis ?? { kind: 'setup', machineId: input.machineId,
    desiredRevision: input.desiredRevision, ...(input.selection === undefined ? {} : { selection: input.selection }) }, steps, nativeFacts,
    ...(firstPresenceStepIds ? { firstPresenceStepIds } : {}),
    ...(checks.length ? { checks, checkFacts: checks.map(check => factsByCheck.get(check.id)!),
      selectedCheckIds: checks.filter(check => selectedCheckIds.has(check.id)).map(check => check.id) } : {}) });
}
