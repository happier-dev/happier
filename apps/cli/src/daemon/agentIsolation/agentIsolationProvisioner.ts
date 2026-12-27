import { createMachineSetupEffectPlan, applyMachineSetupEffectPlan, checkMachineSetupEffectPlan, createMachineSetupNativeBackend, readMachineSetupObservationFailureV1, findMachineSetupBlockingObservationV1, type MachineSetupBackend } from '@happier-dev/cli-common/machineSetup';
import { resolveMachineAgentExecutionPlacementV1, readMachineAgentIsolationPolicyV1, type AgentIsolationEffectPlanV1, type MachineAgentIsolationPolicyV1, type MachineAgentIsolationPreviewResultV1, type MachineAgentIsolationStatusV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import type { MachineElevatedResultV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { MachineSetupEffectPlanV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { MachineAgentIsolationUnavailableStatusV1Schema } from '@happier-dev/protocol/machines/agentIsolationV1';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { checkElevatedMachineSetupPlanResult, runElevatedEffect, runElevatedMachineSetupIntent, type MachineElevationDependencies } from '@/machines/adminAccess/runElevatedEffect';
import { buildAgentIsolationMemberRetirementSteps,
  type AgentIsolationMemberRequester, type AgentIsolationDaemonObservation } from './provisioning';
import { readAgentIsolationNativeIdentity, type AgentIsolationMemberNativeIdentity } from './agentIsolationNativeIdentity';
import { readAgentIsolationMemberBindingForAccount, writeAgentIsolationMemberBinding,
  type AgentIsolationMemberBindingScope } from './memberBindings';
import { projectAgentIsolationBootstrapRetirement } from './bootstrapRetirement';
import { resolveAgentIsolationEffectIntentResult } from './effectIntent';
import type { AgentIsolationMemberCliRuntime } from './memberCliRuntime';
import type { AgentIsolationReadinessSystem } from './agentIsolationReadiness';
import type { MachineNativeEffectContext } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { describeMachineSetupSessionRefresh, readMachineSetupSessionRefreshRequirement } from '@/daemon/service/userManagerGroups';
export { ensureAgentIsolationMember, type EnsureAgentIsolationMemberInput,
  type EnsureAgentIsolationMemberResult } from './ensureAgentIsolationMember';
export { readAgentIsolationMemberBinding, readAgentIsolationMemberBindingForAccount, readAgentIsolationMemberLaunchIdentity,
  readProvisionedRequesterAccounts, writeAgentIsolationMemberBinding,
  projectAgentIsolationMemberBinding, type AgentIsolationMemberBinding, type AgentIsolationMemberBindingScope } from './memberBindings';

export type AgentIsolationEffectDependencies = Readonly<{
  platform: NodeJS.Platform;
  installedCli: string;
  memberCliRuntime?: AgentIsolationMemberCliRuntime;
  sharedCliRuntime?: AgentIsolationMemberCliRuntime;
  /** Lets the file sync engine arrive before a plan reads the runtime, so its own download can't change a reviewed plan. */
  prepareSyncEngine?(): Promise<void>;
  /** Former code root whose named-UID ancestor grants retire at provisioning. */
  legacyPluginCodeRoot?: string;
  readRoots(): readonly Readonly<{ rootId: string; path: string }>[] | null;
  /** Called when the folder list `readRoots` reads changes, so a check that needed it can take place. */
  subscribeRoots?(listener: () => void): () => void;
  readSessionsToReplace(): number;
  readMemberBindingScope?(): AgentIsolationMemberBindingScope | null;
  protectedRoots?: readonly string[];
  scmRegistry?: import('@/scm/registry').ScmBackendRegistry;
  /** The native setup adapter is the OS boundary, shared with root APPLY. */
  backend?: MachineSetupBackend;
  /** Present only at the daemon composition; optional OS override is for native boundary tests. */
  nativeReadiness?: Readonly<{ privateRoots: readonly string[]; system?: AgentIsolationReadinessSystem }>;
  elevation: Omit<MachineElevationDependencies, 'verifyCurrent'>;
  /** Incumbent observer's held fact for read-only status qualification. */
  readDaemonObservation?(): AgentIsolationDaemonObservation | null;
  readStatusVersion?(): number | undefined;
  publishStatus(status: MachineAgentIsolationStatusV1,
    shouldPublish?: (heldStatus: MachineAgentIsolationStatusV1 | undefined) => boolean): Promise<void>;
}>;
export type PreparedAgentIsolationEffects = Readonly<{
  preview: Extract<MachineAgentIsolationPreviewResultV1, { kind: 'ready' }>;
  setupPlan: MachineSetupEffectPlanV1;
  /** Ask reads and applies the reviewed effects in one attended dialogue, so this review holds no root facts yet. */
  attended?: true;
  pendingStatus?: Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }>;
  daemonObservation?: AgentIsolationDaemonObservation;
}>;

export async function resolveAgentIsolationEffectIntent(enabled: boolean, effects: AgentIsolationEffectDependencies,
  requesterIdentity?: AgentIsolationMemberRequester, retainedMemberUid?: number, memberProvisioning?: 'linuxUsersV1') {
  const result = await resolveAgentIsolationEffectIntentResult(enabled, effects, requesterIdentity, retainedMemberUid, memberProvisioning);
  return result.kind === 'ready' ? result.intent : null;
}

/** One review/digest owner, reused before every CAS and inside elevated APPLY. */
export async function prepareAgentIsolationEffects(input: Parameters<typeof prepareAgentIsolationEffectsResult>[0],
  effects: AgentIsolationEffectDependencies): Promise<PreparedAgentIsolationEffects | null> {
  const result = await prepareAgentIsolationEffectsResult(input, effects);
  return 'preview' in result ? result : null;
}

/** Native CHECK owns the pending fact. Publication and reviewed recovery carry
 * its single result; paths come only from the validated reviewed declaration. */
function projectAgentIsolationPendingNativeStatus(plan: MachineSetupEffectPlanV1): Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }> | null {
  const pending = plan.nativeFacts.find(fact => fact.status !== 'satisfied');
  if (!pending) return null;
  const step = plan.steps.find(candidate => candidate.id === pending.stepId);
  const requiredFact = pending.facts.requiredFact, detail = pending.facts.pendingReason;
  return { kind: 'unavailable', code: 'provisioning_unavailable', prerequisite: {
    reason: 'native_effect_pending', requiredFact: typeof requiredFact === 'string' ? requiredFact : step?.kind ?? 'native_setup',
    ...(typeof detail === 'string' ? { detail } : {}),
    ...(step?.kind === 'pathTraversal' ? { path: step.path } : {}), remedy: 'machines.agentIsolation.preview',
  } };
}

/** Read-only preparation preserves the native/elevation owner's prerequisite;
 * mutation callers retain their existing null contract through the wrapper. */
export async function prepareAgentIsolationEffectsResult(input: Readonly<{
  machineId: string; enabled: boolean; port: MachineMetadataFieldPortV1;
  status: MachineAgentIsolationStatusV1; expectedPolicy?: MachineAgentIsolationPolicyV1;
  operationId?: string; signal?: AbortSignal; verifyCurrent?: () => Promise<boolean>;
  allowPrompt?: false;
  /** The root facts an attended apply already read; its settlement does not ask for the password again. */
  checkedPlan?: MachineSetupEffectPlanV1;
  memberProvisioning?: 'linuxUsersV1';
  requesterIdentity?: AgentIsolationMemberRequester;
}>, effects: AgentIsolationEffectDependencies): Promise<PreparedAgentIsolationEffects
  | Extract<MachineAgentIsolationPreviewResultV1, { kind: 'unavailable' }>> {
  const unavailable = (code: Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }>['code'] = 'provisioning_unavailable') =>
    ({ kind: 'unavailable', status: { kind: 'unavailable', code } } as const);
  if (effects.platform !== 'linux') return unavailable('unsupported_platform');
  if (input.requesterIdentity && (input.requesterIdentity.requester.machineId !== input.machineId
    || input.requesterIdentity.requester.installationId !== effects.elevation.installationId)) return unavailable();
  const snapshot = await input.port.read();
  if (snapshot.status !== 'ready') return unavailable('metadata_unavailable');
  const policy = readMachineAgentIsolationPolicyV1(snapshot.metadata);
  if (policy.status !== 'ready') return unavailable('metadata_unavailable');
  const resolved = await resolveAgentIsolationEffectIntentResult(input.enabled, effects, input.requesterIdentity, undefined, input.memberProvisioning);
  if (resolved.kind === 'unavailable') return resolved;
  const intent = resolved.intent;
  const { roots, ancestorAcls, sessionsToReplace, steps } = intent;
  const memberReview = input.enabled && input.memberProvisioning === 'linuxUsersV1'
    ? { memberProvisioning: 'linuxUsersV1' as const } : {};
  const basis: MachineSetupEffectPlanV1['basis'] = { kind: 'agentIsolation', machineId: input.machineId, enabled: input.enabled,
    expectedPolicy: input.expectedPolicy ?? policy.policy, review: { roots, ancestorAcls, sessionsToReplace, ...memberReview } };
  const observationSteps = ('retirementObservations' in intent ? intent.retirementObservations : undefined) ?? steps;
  // An uninspected Off inventory is advisory: no native effect may be admitted.
  let setupPlan = createMachineSetupEffectPlan({ basis, steps: [], nativeFacts: [] });
  let attended = false;
  if (observationSteps.length && !effects.backend && input.operationId && input.verifyCurrent) {
    const checked = await checkElevatedMachineSetupPlanResult({ machineId: input.machineId, operationId: input.operationId,
      basis, steps: observationSteps, signal: input.signal }, { ...effects.elevation,
      ...(input.allowPrompt === false ? { prompt: undefined } : {}), verifyCurrent: input.verifyCurrent });
    if (checked.outcome === 'checked') setupPlan = checked.plan;
    else if (input.enabled && checked.outcome === 'needs_attendance') {
      attended = true;
      setupPlan = createMachineSetupEffectPlan({ basis, steps: observationSteps, nativeFacts: observationSteps.map(step => ({
        stepId: step.id, status: 'unavailable' as const, facts: {} })) });
    } else if (input.enabled) return { ...unavailable(),
      ...(checked.outcome === 'not_applied' ? { setup: checked } : {}) };
  } else if (observationSteps.length) setupPlan = await checkMachineSetupEffectPlan({ basis, steps: observationSteps, backend: effects.backend ?? createMachineSetupNativeBackend() });
  const retirement = !input.enabled ? ('retirement' in intent ? intent.retirement : undefined)
    ?? [...projectAgentIsolationBootstrapRetirement({ steps: observationSteps, nativeFacts: setupPlan.nativeFacts }),
      ...('retirementWarnings' in intent ? intent.retirementWarnings ?? [] : [])] : undefined;
  if (retirement) {
    const removals = new Set(retirement.filter(effect => effect.action === 'remove').map(effect => effect.stepId));
    setupPlan = createMachineSetupEffectPlan({ basis, steps: setupPlan.steps.filter(step => removals.has(step.id)),
      nativeFacts: setupPlan.nativeFacts.filter(fact => removals.has(fact.stepId)) });
  }
  const nativeFailure = attended ? undefined : findMachineSetupBlockingObservationV1(setupPlan);
  if (nativeFailure) {
    const reasonCode = nativeFailure.status === 'unsupported' ? 'native_check_unsupported' : 'native_check_unavailable';
    return { ...unavailable(), setup: { outcome: 'not_applied', reasonCode,
      failure: readMachineSetupObservationFailureV1(nativeFailure) } };
  }
  const plan: AgentIsolationEffectPlanV1 = { ...memberReview, roots: roots.map(root => ({ ...root,
    changes: input.enabled && setupPlan.nativeFacts.find(fact => fact.stepId === `workspace-${root.rootId}`)?.status !== 'satisfied'
      ? ['group', 'setgid', 'mode', 'gitShared', 'safeDirectory'] : [] })), ancestorAcls, sessionsToReplace,
    requiresAdmin: setupPlan.nativeFacts.some(fact => fact.status !== 'satisfied'), planDigest: setupPlan.planDigest,
    ...(retirement ? { retirement } : {}) };
  let pendingStatus: PreparedAgentIsolationEffects['pendingStatus'];
  if (input.enabled && policy.policy.enabled) {
    pendingStatus = attended ? undefined : projectAgentIsolationPendingNativeStatus(setupPlan) ?? undefined;
    if (!pendingStatus) {
      // Refreshing the user manager inline can terminate the daemon before Apply settles.
      const refresh = await readMachineSetupSessionRefreshRequirement([input.checkedPlan ?? setupPlan]);
      if (refresh) pendingStatus = { kind: 'unavailable', code: 'provisioning_unavailable', prerequisite: {
        reason: 'native_effect_pending', requiredFact: 'daemon_group_refresh',
        detail: describeMachineSetupSessionRefresh(refresh, 'Review Agent isolation again after reconnecting.'),
        remedy: 'machines.agentIsolation.preview',
      } };
    }
  }
  return { setupPlan, ...(attended ? { attended: true as const } : {}), ...(pendingStatus ? { pendingStatus } : {}),
    ...('daemonObservation' in intent ? { daemonObservation: intent.daemonObservation } : {}),
    preview: { kind: 'ready', plan, policy: policy.policy,
      metadataVersion: snapshot.metadataVersion, status: pendingStatus ?? input.status } };
}

export type ApplyAgentIsolationMemberEffectsInput = Readonly<{
  machineId: string; requesterIdentity: AgentIsolationMemberRequester; operationId: string; activeServerDir: string;
  port: MachineMetadataFieldPortV1; status?: MachineAgentIsolationStatusV1;
  /** Omitted only by the owner-reviewed lazy setup/recovery operation. Public
   * preview/set and explicit prepared callers retain exact digest admission. */
  expectedPlanDigest?: string;
  signal?: AbortSignal;
  /** Local operation/installation/cancellation custody after Home admission. */
  verifyCurrent(): Promise<boolean>;
  nativeEffectContext: MachineNativeEffectContext;
}>;
export type ApplyAgentIsolationMemberEffectsResult = Readonly<{
  kind: 'ready'; identity: AgentIsolationMemberNativeIdentity; daemonObservation: AgentIsolationDaemonObservation;
}> | Readonly<{ kind: 'not_ready'; result: Exclude<MachineElevatedResultV1, { outcome: 'applied' }>;
  readinessCode?: Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }>['code'];
  probeFailure?: Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }>['probeFailure']; }>;

/** The single member mutation owner, consumed by both explicit reviewed plans
 * and owner-authorized first use/recovery. Callers never mint an approval or
 * upgrade the requester's role; the existing setup operation encloses binding
 * commit as well as native CHECK/APPLY.
 */
export async function applyAgentIsolationMemberEffects(input: ApplyAgentIsolationMemberEffectsInput,
  effects: AgentIsolationEffectDependencies): Promise<ApplyAgentIsolationMemberEffectsResult> {
  const refused = (reasonCode: 'cancelled' | 'plan_stale' | 'denied'): Extract<ApplyAgentIsolationMemberEffectsResult, { kind: 'not_ready' }> =>
    ({ kind: 'not_ready', result: { outcome: 'not_applied', reasonCode } });
  if (input.nativeEffectContext.operation.operationId !== input.operationId
    || input.requesterIdentity.requester.machineId !== input.machineId
    || input.requesterIdentity.requester.installationId !== effects.elevation.installationId) return refused('plan_stale');
  if (input.signal?.aborted) return refused('cancelled');
  if (!await input.verifyCurrent()) return refused('plan_stale');
  if (effects.platform !== 'linux') return { kind: 'not_ready', result: { outcome: 'not_applied', reasonCode: 'platform_unsupported' } };
  try {
    const snapshot = await input.port.read();
    if (snapshot.status !== 'ready') return refused('denied');
    const policy = readMachineAgentIsolationPolicyV1(snapshot.metadata);
    if (policy.status !== 'ready' || resolveMachineAgentExecutionPlacementV1({ policy: policy.policy, platform: effects.platform }) !== 'member') return refused('denied');
    const scope = { activeServerDir: input.activeServerDir, homeServerIdentityId: input.requesterIdentity.homeServerIdentityId,
      machineId: input.machineId, installationId: input.requesterIdentity.requester.installationId };
    const binding = await readAgentIsolationMemberBindingForAccount(scope, input.requesterIdentity.requester.accountId);
    // Admission was checked once at entry; subsequent steps stop only on the local cancel signal.
    const verify = async () => !input.signal?.aborted;
    const acceptPlan = async (plan: MachineSetupEffectPlanV1) => {
      const retained = binding ?? await readAgentIsolationMemberBindingForAccount(scope, input.requesterIdentity.requester.accountId);
      if (!retained) return true;
      // Root CHECK already proves full provenance. Retained private data also
      // reserves its numeric UID/home before any native mutation or RunAs grant.
      const account = plan.nativeFacts.find(fact => fact.stepId === 'agent-account');
      const accountStep = plan.steps.find(step => step.id === 'agent-account');
      if (account?.facts.present === false) return accountStep?.kind === 'user' && accountStep.uid === retained.uid
        && account.facts.availableUid === retained.uid;
      return account?.facts.present === true && account.facts.uid === retained.uid
        && account.facts.username === retained.username && account.facts.home === retained.home;
    };
    let daemonObservation: AgentIsolationDaemonObservation | undefined;
    if (input.expectedPlanDigest !== undefined) {
      const prepared = await prepareAgentIsolationEffects({ ...input, verifyCurrent: verify, enabled: true,
        status: input.status ?? { kind: 'unavailable', code: 'provisioning_unavailable' } }, effects);
      if (!prepared || prepared.setupPlan.planDigest !== input.expectedPlanDigest) return refused('plan_stale');
      if (!await acceptPlan(prepared.setupPlan)) return refused('denied');
      daemonObservation = prepared.daemonObservation;
      if (input.signal?.aborted) return refused('cancelled');
      if (prepared.preview.plan.requiresAdmin) {
        if (effects.backend) {
          const result = await applyMachineSetupEffectPlan({ plan: prepared.setupPlan,
            backend: effects.backend, signal: input.signal });
          if (result.status !== 'applied') return result.status === 'outcome_unknown'
            ? { kind: 'not_ready', result: { outcome: 'outcome_unknown' } } : refused(result.status === 'cancelled' ? 'cancelled' : 'denied');
        } else {
          const result = await runElevatedEffect({ machineId: input.machineId, operationId: input.operationId, signal: input.signal,
            effect: { kind: 'setupOperation', plans: [{ plan: prepared.setupPlan }] } },
          { ...effects.elevation, verifyCurrent: verify });
          if (result.outcome !== 'applied') return { kind: 'not_ready', result };
          daemonObservation = result.observation;
        }
      }
    } else {
      const intent = await resolveAgentIsolationEffectIntent(true, effects, input.requesterIdentity, binding?.uid);
      if (!intent) return refused('denied');
      const result = await runElevatedMachineSetupIntent({ machineId: input.machineId, operationId: input.operationId,
        signal: input.signal, basis: { kind: 'agentIsolation', machineId: input.machineId, enabled: true,
          expectedPolicy: policy.policy, review: { roots: intent.roots, ancestorAcls: intent.ancestorAcls,
            sessionsToReplace: intent.sessionsToReplace, memberProvisioning: 'linuxUsersV1' } }, steps: intent.steps, acceptPlan },
      { ...effects.elevation, verifyCurrent: verify });
      if (result.outcome !== 'applied') return { kind: 'not_ready', result };
      daemonObservation = result.observation;
    }
    if (input.signal?.aborted) return refused('cancelled');
    if (!daemonObservation) return refused('plan_stale');
    const identity = await readAgentIsolationNativeIdentity({ requesterIdentity: input.requesterIdentity,
      ...(binding ? { expectedUid: binding.uid } : {}), signal: input.signal }, effects.backend);
    if (input.signal?.aborted) return refused('cancelled');
    await writeAgentIsolationMemberBinding(input.activeServerDir, identity);
    return { kind: 'ready', identity, daemonObservation };
  } catch (error) {
    const result = refused(input.signal?.aborted ? 'cancelled' : 'denied');
    if (input.signal?.aborted || !(error instanceof PluginError) || error.code !== 'agent_isolation_unavailable') return result;
    const detail = error.details;
    const code = MachineAgentIsolationUnavailableStatusV1Schema.shape.code.safeParse(
      detail && typeof detail === 'object' && !Array.isArray(detail) ? Reflect.get(detail, 'reason') : undefined);
    return code.success ? { ...result, readinessCode: code.data } : result;
  }
}

/** Exact server-authorized loss is serialized by its existing setup-operation owner. */
export async function retireAgentIsolationMemberIdentity(input: Readonly<{
  scope: AgentIsolationMemberBindingScope; accountId: string; operationId: string; signal?: AbortSignal;
  nativeEffectContext: MachineNativeEffectContext;
  /** Local custody after the receiver's one Home admission, never another Home read. */
  isCurrentInstallation(): boolean;
  /** Existing lifecycle boundary: admitted finite work finishes before this settles. */
  waitForNaturalBoundary(): Promise<Readonly<{ kind: 'settled' | 'incomplete' }>>;
  /** Exact physical socket/material cleanup, independent of launch withdrawal. */
  cleanupOwnedWork(): Promise<Readonly<{ kind: 'settled' | 'incomplete' }>>;
}>, effects: AgentIsolationEffectDependencies): Promise<Readonly<{ kind: 'settled' | 'incomplete' }>> {
  let nativeSettled = false;
  let boundarySettled = false;
  const current = () => !input.signal?.aborted && input.isCurrentInstallation();
  const verifyCurrent = async () => current();
  try {
    if (current() && input.nativeEffectContext.operation.operationId === input.operationId
      && input.scope.installationId === effects.elevation.installationId) {
      // The existing lifecycle owner closes open-ended work immediately and
      // lets admitted finite work finish. Never withdraw RunAs/material while
      // that owner still reports work before its natural boundary.
      boundarySettled = (await input.waitForNaturalBoundary()).kind === 'settled';
      if (!boundarySettled || !current()) return { kind: 'incomplete' };
      const requesterIdentity: AgentIsolationMemberRequester = { kind: 'isolated', separationRequired: true,
        homeServerIdentityId: input.scope.homeServerIdentityId, requester: { serverId: input.scope.homeServerIdentityId,
          accountId: input.accountId, machineId: input.scope.machineId, installationId: input.scope.installationId } };
      {
        const daemon = await effects.elevation.observe();
        if (daemon.daemonIdentity !== 'nonRoot' || !daemon.daemonUsername) throw new Error('daemon_identity_unavailable');
        // Withdrawal grants no identity authority. The native file owner proves
        // the exact content/root/mode/no-symlink contract; account or binding
        // drift must not prevent removing that verified launch permission.
        const steps = buildAgentIsolationMemberRetirementSteps({ daemonUsername: daemon.daemonUsername,
          binaryPath: effects.installedCli, memberBinaryPath: effects.memberCliRuntime?.executable, requesterIdentity });
        const basis: MachineSetupEffectPlanV1['basis'] = { kind: 'agentIsolation', machineId: input.scope.machineId,
          enabled: true, expectedPolicy: { enabled: true }, review: { roots: [], ancestorAcls: [], sessionsToReplace: 0 } };
        const result = await runElevatedMachineSetupIntent({ machineId: input.scope.machineId, operationId: input.operationId,
          basis, steps, signal: input.signal }, { ...effects.elevation, verifyCurrent });
        nativeSettled = result.outcome === 'applied';
      }
    }
  } catch { /* Exact resource cleanup remains independent of native setup success. */ }
  try {
    if (!boundarySettled || !current()) return { kind: 'incomplete' };
    const cleanup = await input.cleanupOwnedWork();
    return nativeSettled && cleanup.kind === 'settled' && current() ? { kind: 'settled' } : { kind: 'incomplete' };
  } catch { return { kind: 'incomplete' }; }
}
