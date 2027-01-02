import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import type { ActionOperationDomainRefV1 } from '@happier-dev/protocol/actions/operations/v1';
import { MachineSudoPasswordPromptV1Schema, type MachineElevationFailureV1, type MachineSudoPasswordPromptV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { SystemTaskExecutionError } from '@happier-dev/cli-common/systemTasks';
import { createMachineSetupEffectPlan, createMachineSetupNativeBackend, applyMachineSetupEffectPlans, machineSetupPlansRequireAdministratorV1,
  runMachineSetupNativeCommand, buildUserManagerGroupRefreshStep, machineSetupPlansAreSatisfiedV1,
  type MachineSetupApplyResultV1 } from '@happier-dev/cli-common/machineSetup';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { hasUnsupportedMachineSetupScriptCheckV1, mergeMachineSetupsV1, isMachineSetupRecipeItemV1, type MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import type { MachineSetupPlanResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { MachineSetupEffectPlanV1, MachineSetupBoundTargetBasisV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { selectMachineSetupRecipeItemsV1,
  machineSetupItemKeyV1, projectMachineSetupSourceChangeExecutionV1,
  type MachineSetupExclusionV1, type MachineSetupSourceV1, type MachineSetupSourceFactsMapV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { executeRetainedSshTransition, type RetainedSshTransitionInput } from '../reachability/retainedSshTransition';
import { runElevatedEffect, runElevatedMachineSetupIntent, type MachineElevationDependencies } from '../adminAccess/runElevatedEffect';
import { resolveMachineSetupNativeEffects } from './machineSetupNativeEffects';
import { createSetupOperationSnapshot, machineSetupScriptStepId } from './setupOperationSnapshot';
import { createChromeForTestingArchiveEffects } from './chromeForTestingArchiveEffects';
import { readArchiveInstallFailure } from './archiveInstallFailure';
import { createCloudflaredArchiveEffects } from './cloudflaredArchiveEffects';
import { readMachineSetupSessionRefreshRequirement, describeMachineSetupSessionRefresh, readSetupJournalRestartExpectation,
  type DaemonGroupRefreshNative } from '@/daemon/service/userManagerGroups';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ProjectSetupOperationContext } from '@/workspaces/projectSetup/projectSetupExecution';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import type { SecretReferenceOverlayEnvironmentInput } from '@/settings/secrets/secretReferenceOverlay';
import type { TerminalPtySessionManager } from '@/terminal/pty/sessions';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, posix } from 'node:path';
import { userInfo } from 'node:os';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { expandHomeDirPath } from '@/utils/path/expandHomeDirPath';
import type { MachineSetupOperationReferenceV1 } from '@happier-dev/protocol/machines/setup/machineSetupOperationV1';
import { executeHostFiniteTerminalProcess } from '@/terminal/pty/finiteProcess';
import { resolveFiniteTerminalShell } from '@/terminal/pty/shells';
import { prepareProjectNativeToolchain, ProjectNativeToolchainUncertainError } from '@/workspaces/toolchain/prepareProjectNativeToolchain';
import { resolveSecretReferenceOverlayEnvironment } from '@/settings/secrets/secretReferenceOverlay';
import type { TerminalPtyCustody } from '@/terminal/pty/sessions';
import { listMachineSetupAdaptersV1 } from '@happier-dev/protocol/plugins/contributions/projectNativeAdapters';
import {
  machineNativeEffectAdmission,
  MachineNativeEffectAdmissionError,
  type MachineNativeEffectContext,
  type MachineNativeEffectKey,
} from '@/daemon/local/services/launch/machineNativeEffectAdmission';

/** Transport IO for an unenrolled target. The controller has already selected
 * the execution principal and administrator permission; commands never elevate
 * on the controller or acquire a second target admission. */
export type BoundMachineSetupTarget = Readonly<{
  administrator: boolean;
  run: ProjectNativeToolchainIo['run'];
  writeConfiguration(path: string, content: string, signal: AbortSignal): Promise<void>;
  /** Execute the incumbent effect interpreter on the target, including its
   * filesystem effects. Substituting only its command runner is insufficient. */
  applyPlans?: (plans: readonly MachineSetupEffectPlanV1[], signal: AbortSignal,
    onProgress: NonNullable<Parameters<typeof applyMachineSetupEffectPlans>[0]['onProgress']>) => Promise<MachineSetupApplyResultV1>;
}>;

export type ApplyMachineSetupInput = Readonly<{
  homeId: string;
  machineId: string;
  preset?: Readonly<{ id: string; revision: number; name?: string }>;
  requesterAccountId: string;
  userHomeDirectory: string;
  /** Original wire sources for operation recovery, before opening presets or materializing credentials. */
  authoredSource?: Extract<ActionOperationDomainRefV1, { kind: 'machineSetup' }>['source'];
  /** Ordered admitted source copies; a single internal stage uses the same owner. */
  setup: MachineSetupV1 | MachineSetupV1[];
  recipePlans?: NonNullable<MachineSetupPlanResultV1['recipePlans']>;
  removalPlans?: NonNullable<MachineSetupPlanResultV1['removalPlans']>;
  exclusions?: readonly MachineSetupExclusionV1[];
  /** Captured by the receiving target, never supplied as caller authority. */
  sourceChange?: Readonly<{ currentSources: MachineSetupSourceV1; currentSourceFacts?: MachineSetupSourceFactsMapV1;
    currentExclusions: readonly MachineSetupExclusionV1[]; sources: MachineSetupSourceV1; mode?: 'update' | 'recovery';
    candidateSourceIndex?: number }>;
  elevation?: MachineElevationDependencies;
  /** Whether the Home still reaches this daemon, asked while a firewall change can be undone. */
  readDaemonProof?: RetainedSshTransitionInput['readDaemonProof'];
  groupRefreshNative?: DaemonGroupRefreshNative;
  operation: ProjectSetupOperationContext;
  terminalSessions?: Pick<TerminalPtySessionManager, 'ensure' | 'waitForExit' | 'requestStop' | 'observeOutput'>;
  environmentIo: ProjectNativeToolchainIo;
  boundTarget?: BoundMachineSetupTarget;
  /** Controller-admitted Session/resource association, never an online guest identity. */
  boundBasis?: MachineSetupBoundTargetBasisV1;
  secretEnvironment?: Omit<SecretReferenceOverlayEnvironmentInput, 'secretReferenceOverlay'>;
  hostEnvironment?: NodeJS.ProcessEnv;
  produceProcessEnvironment?: import('@/daemon/connectedServices/materialize/processConnectedAccountEnvironment').ConnectedAccountProcessEnvironmentProducer;
  platform?: NodeJS.Platform;
  managedId?: string;
  terminalCustody?: TerminalPtyCustody;
  signal?: AbortSignal;
  /** Nested host setup stages reuse their containing operation's full admission. */
  nativeEffectContext?: MachineNativeEffectContext;
  /** The service owner resolves reviewed ids to native project identities. */
  resolveSetupScriptServiceEffects?: (serviceIds: readonly string[]) => Promise<readonly MachineNativeEffectKey[]>;
  /** Existing native capture custody; receipt publication is outside this lifetime. */
  settleNative?: () => Promise<void>;
  /** Publish setup progress only after the complete native key set is admitted. */
  onAdmitted?: () => Promise<void>;
  onTailnetMembershipDispatch?: () => Promise<void>;
  /** Joining a tailnet can cut the Home connection. Waits for the one reconnect and reads administrator access through it. */
  settleTailnetReconnect?: () => Promise<Pick<MachineElevationDependencies, 'readPolicy' | 'observe'> | undefined>;
  /** Native first-presence belongs to the executor that observed it before mutation. */
  onSetupApplied?: (plans: readonly MachineSetupEffectPlanV1[], result: MachineSetupApplyResultV1) => void;
  /** Receiving metadata publication retains these confirmed completions if a later script fails. */
  onScriptExecuted?: (index: number) => void;
  onScriptCompleted?: (index: number) => void;
  isCurrent(): Promise<boolean>;
}>;
type AdmittedMachineSetupInput = Omit<ApplyMachineSetupInput, 'setup'> & Readonly<{
  setup: MachineSetupV1; sources: readonly MachineSetupV1[];
  retainedToolchain?: MachineSetupV1['toolchain'];
  plans: readonly MachineSetupEffectPlanV1[];
  taskKind: 'machine.setup.apply.v1' | 'machine.setup.remove.v1';
  emit?: MachineElevationDependencies['emit'];
}>;
/** Removal admits only declared plans; copied setup is never an effect operand. */
export type RemoveMachineSetupInput = Omit<ApplyMachineSetupInput, 'setup' | 'recipePlans' | 'removalPlans' | 'secretEnvironment' | 'sourceChange'> & Readonly<{
  plans: readonly MachineSetupEffectPlanV1[];
}>;

/** Unconfirmed physical settlement cannot publish a failed Setup or permit a
 * new attempt. Both enrolled and bound targets consume this result owner. */
export function isMachineSetupResultUnsettled(result: ActionExecuteResult): boolean {
  return !result.ok && (result.errorCode === 'outcome_uncertain' || result.errorCode === 'outcome_unknown' || result.errorCode === 'stop_unconfirmed'
    || result.errorCode === 'native_toolchain_termination_incomplete' || result.errorCode === 'plugin_exec_termination_incomplete');
}

/** The native owner normalizes shared tools/refs once; script bodies remain separate. */
export function prepareMachineSetupStages(sources: readonly MachineSetupV1[], recipePlans?: NonNullable<MachineSetupPlanResultV1['recipePlans']>,
  exclusions: readonly MachineSetupExclusionV1[] = [], sourceChange?: ApplyMachineSetupInput['sourceChange'],
  boundBasis?: MachineSetupBoundTargetBasisV1):
  Readonly<{ ok: true; setup: MachineSetupV1; sources: readonly MachineSetupV1[]; retainedToolchain?: MachineSetupV1['toolchain'] }> | ActionExecuteFailure {
  const merged = mergeMachineSetupsV1(sources);
  if (!merged.ok) return merged;
  if (recipePlans?.some(entry => {
    const item = sources[entry.sourceIndex]?.items?.[entry.itemIndex];
    return !item || !isMachineSetupRecipeItemV1(item) || (boundBasis
      ? !sameStrictJsonValue(entry.plan.basis, boundBasis)
      : entry.plan.basis.kind !== 'setup' || !sameStrictJsonValue(entry.plan.basis.selection, item.selection));
  })) return { ok: false, errorCode: 'plan_changed', error: 'plan_changed' };
  if (sourceChange && !sameStrictJsonValue(sourceChange.sources.map(source => source.setup), sources)) return {
    ok: false, errorCode: 'plan_changed', error: 'plan_changed',
  };
  const execution = sourceChange ? projectMachineSetupSourceChangeExecutionV1(sourceChange.currentSources,
    sourceChange.sources, merged.setup, sourceChange.currentExclusions,
    { currentSourceFacts: sourceChange.currentSourceFacts, mode: sourceChange.mode, candidateSourceIndex: sourceChange.candidateSourceIndex })
    : { ok: true as const, setup: merged.setup, sources };
  if (!execution.ok) return execution;
  if (recipePlans === undefined && sources.some(setup => setup.items?.length)) return {
    ok: false, errorCode: 'machine_setup_items_unsupported', error: 'machine_setup_items_unsupported',
  };
  const recipeItems = selectMachineSetupRecipeItemsV1(sources, exclusions,
    sourceChange ? execution.sources : undefined).filter(entry => entry.execute);
  if (recipePlans) {
    if (recipeItems.length !== recipePlans.length || recipeItems.some((item, index) => {
      const entry = recipePlans[index];
      return !entry || entry.sourceIndex !== item.sourceIndex || entry.itemIndex !== item.itemIndex;
    })) return { ok: false, errorCode: 'plan_changed', error: 'plan_changed' };
  }
  if (hasUnsupportedMachineSetupScriptCheckV1(execution.sources)) return {
    ok: false, errorCode: 'machine_setup_script_check_unsupported', error: 'machine_setup_script_check_unsupported',
  };
  const selectedKeys = new Set(recipeItems.map(entry => machineSetupItemKeyV1(entry.item)));
  const retainedToolchain = !execution.setup.toolchain
    && execution.setup.scripts?.some(script => script.body) ? merged.setup.toolchain : undefined;
  return { ok: true, setup: execution.setup.items === undefined ? execution.setup : { ...execution.setup,
    items: execution.setup.items.filter(item => !isMachineSetupRecipeItemV1(item) || selectedKeys.has(machineSetupItemKeyV1(item))),
  }, sources: execution.sources, retainedToolchain };
}

type MachineSetupExecutionResult = ActionExecuteFailure | Readonly<{ ok: true; result: MachineSetupOperationReferenceV1 }>;

export async function applyMachineSetup(input: ApplyMachineSetupInput,
  prepared = prepareMachineSetupStages(Array.isArray(input.setup) ? input.setup : [input.setup], input.recipePlans, input.exclusions, input.sourceChange, input.boundBasis)): Promise<MachineSetupExecutionResult> {
  if (!prepared.ok) return prepared;
  const plans = [...(input.removalPlans ?? []).map(entry => entry.plan), ...(input.recipePlans ?? []).map(entry => entry.plan)];
  const operationId = input.operation.operationAcceptance?.operationId ?? input.operation.actionRequestId;
  const admitted = input.boundTarget
    ? input.boundBasis !== undefined && input.boundBasis.managedId === input.managedId
      && input.boundBasis.operationId === operationId
    : plans.every(plan => plan.basis.kind === 'setup' && plan.basis.machineId === input.machineId);
  if (!admitted) {
    return { ok: false, errorCode: 'plan_changed', error: 'plan_changed' };
  }
  return await startMachineSetup({ ...input, setup: prepared.setup, sources: prepared.sources,
    retainedToolchain: prepared.retainedToolchain, plans, taskKind: 'machine.setup.apply.v1' });
}

export async function removeMachineSetup(input: RemoveMachineSetupInput): Promise<MachineSetupExecutionResult> {
  if (input.plans.some(plan => plan.basis.kind !== 'setup' || plan.basis.machineId !== input.machineId)) {
    return { ok: false, errorCode: 'plan_changed', error: 'plan_changed' };
  }
  return await startMachineSetup({ ...input, setup: {}, sources: [], taskKind: 'machine.setup.remove.v1' });
}

function isDaemonManagedArchive(step: MachineSetupEffectPlanV1['steps'][number]): boolean {
  return step.kind === 'cloudflaredArchive' || step.kind === 'chromeForTestingArchive';
}

export async function applyMachineSetupUpdates(input: Omit<ApplyMachineSetupInput,
  'setup' | 'recipePlans' | 'removalPlans' | 'exclusions' | 'sourceChange' | 'secretEnvironment' | 'preset' | 'managedId'> & Readonly<{
    plan: MachineSetupEffectPlanV1;
  }>): Promise<ActionExecuteResult> {
  const { plan } = input;
  let plans: readonly MachineSetupEffectPlanV1[] = [plan];
  if (machineSetupPlansRequireAdministratorV1(plans) && plan.steps.some(isDaemonManagedArchive)) {
    // The reviewed update remains one operation. Each part retains its admitted
    // target while managed archives stay under the daemon's user identity.
    plans = [false, true].map(daemonOnly => {
      const indexes = plan.steps.flatMap((step, index) => isDaemonManagedArchive(step) === daemonOnly ? [index] : []);
      return createMachineSetupEffectPlan({ basis: plan.basis,
        steps: indexes.map(index => plan.steps[index]!), nativeFacts: indexes.map(index => plan.nativeFacts[index]!) });
    });
  }
  return await startMachineSetup({ ...input, setup: {}, sources: [], plans, taskKind: 'machine.setup.apply.v1' });
}

async function startMachineSetup(input: AdmittedMachineSetupInput): Promise<MachineSetupExecutionResult> {
  const signal = input.signal ?? input.operation.signal;
  const operationId = input.operation.operationAcceptance?.operationId ?? input.operation.actionRequestId;
  if (signal.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
  if (!operationId) return { ok: false, errorCode: 'machine_setup_operation_unavailable', error: 'machine_setup_operation_unavailable' };
  const owner = getLiveSystemTasksRunnerAdapter();
  const taskKind = input.taskKind;
  const attachment: Extract<ActionOperationDomainRefV1, { kind: 'machineSetup' }> = {
    kind: 'machineSetup', serverId: input.homeId, machineId: input.machineId,
    ...(input.authoredSource ? { source: input.authoredSource } : {}),
    ...(input.preset ? { preset: input.preset } : {}), ...(input.managedId ? { managedId: input.managedId } : {}),
  };
  const snapshot = createSetupOperationSnapshot(attachment, input.plans, update => input.operation.operationOwnerUpdate.update(update),
    input.sources.flatMap(source => source.scripts ?? []));
  const operation = { ...input.operation, operationOwnerUpdate: { update: snapshot.update } };
  const publishTask = (taskId: string, prompt?: MachineSudoPasswordPromptV1) => {
    snapshot.update({ domainRef: { ...attachment, setupTask: { id: taskId, taskKind, ...(prompt ? { prompt } : {}) } } });
  };
  let outcome: MachineSetupExecutionResult | undefined;
  const task = await owner.startAdmitted({ run: async context => {
    const emit: typeof context.emit = event => { context.emit(event); snapshot.emit(event); };
    const result = await applyMachineSetupWithNativeAdmission({ ...input, operation,
      emit,
      ...(input.elevation ? { elevation: { ...input.elevation, prompt: context.prompt, emit } } : {}),
      signal: context.signal ? AbortSignal.any([signal, context.signal]) : signal });
    outcome = result;
    if (!isMachineSetupResultUnsettled(result)) snapshot.settle(result);
    if (!result.ok) throw new SystemTaskExecutionError(result.errorCode ?? 'machine_setup_apply_failed', result.error);
    return { operationId };
  } }, taskKind, {
    started: task => publishTask(task.taskId),
    prompt: (task, question) => {
      const data = question?.data;
      const prompt = question?.kind === 'sudo.password' && data && typeof data === 'object'
        && 'machineId' in data && data.machineId === input.machineId
        && 'installationId' in data && data.installationId === input.elevation?.installationId
        && 'operationId' in data && data.operationId === operationId
        ? MachineSudoPasswordPromptV1Schema.safeParse({ kind: question.kind,
          adminUsername: 'administratorUsername' in data ? data.administratorUsername : undefined }) : null;
      publishTask(task.taskId, prompt?.success ? prompt.data : undefined);
    },
  });
  const cancel = () => { void owner.cancel(task); };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    const settled = await owner.wait(task);
    return outcome ?? (settled.ok
      ? { ok: false, errorCode: 'machine_setup_apply_failed', error: 'machine_setup_apply_failed' }
      : { ok: false, errorCode: settled.error.code, error: settled.error.message });
  } finally { signal.removeEventListener('abort', cancel); }
}

async function applyMachineSetupWithNativeAdmission(input: AdmittedMachineSetupInput): Promise<MachineSetupExecutionResult> {
  const signal = input.signal ?? input.operation.signal;
  const operationId = input.operation.operationAcceptance?.operationId ?? input.operation.actionRequestId;
  if (signal.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
  if (!operationId) return { ok: false, errorCode: 'machine_setup_operation_unavailable', error: 'machine_setup_operation_unavailable' };
  try {
    // Bound targets are exclusively held by the admitted Session birth. Host
    // native keys describe this controller, so acquiring them for guest effects
    // would create a second, unrelated admission authority.
    if (input.boundTarget) {
      await input.onAdmitted?.();
      return await applyAdmittedMachineSetup(input, () => input.operation.operationOwnerUpdate.update({
        observation: { kind: 'outcome_uncertain', code: 'outcome_uncertain' },
      }));
    }
    const execute = async (context: MachineNativeEffectContext) => {
      try {
        await input.onAdmitted?.();
        return await machineNativeEffectAdmission.runStage(context,
          () => applyAdmittedMachineSetup(input, () => machineNativeEffectAdmission.markUnsettled(context), context));
      } catch (error) {
        if (error instanceof ProjectNativeToolchainUncertainError
          || error && typeof error === 'object' && 'code' in error && error.code === 'plugin_exec_termination_incomplete') {
          machineNativeEffectAdmission.markUnsettled(context);
        }
        throw error;
      }
    };
    if (input.nativeEffectContext) {
      if (input.nativeEffectContext.operation.operationId !== operationId) throw new MachineNativeEffectAdmissionError('admission_unavailable');
      return await execute(input.nativeEffectContext);
    }
    const scope = await resolveMachineSetupNativeEffects({ ...input, signal,
      ...(input.setup.scripts ? { scripts: input.setup.scripts } : {}) });
    return await machineNativeEffectAdmission.run({ operation: { operationId, kind: 'machine_setup', signal }, ...scope,
      ...(input.settleNative ? { settleNative: input.settleNative } : {}) }, execute);
  } catch (error) {
    if (isPluginError(error)) return { ok: false, ...normalizeActionExecutorThrownError(error, 'machines.setup.apply') };
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code : signal.aborted ? 'cancelled' : 'machine_setup_apply_failed';
    return { ok: false, errorCode: code, error: code,
      ...(error instanceof MachineNativeEffectAdmissionError && error.details ? { details: error.details } : {}) };
  }
}

/** Which reviewed programs switch the firewall on or change what it lets through. Taking it away closes nothing. */
const changesFirewall = ({ steps: [step, ...others] }: MachineSetupEffectPlanV1) =>
  step?.kind === 'firewall' && step.operation !== 'remove' && !others.length;

async function applyAdmittedMachineSetup(input: AdmittedMachineSetupInput, onUnsettledNativeProcess: () => void,
  native?: MachineNativeEffectContext): Promise<MachineSetupExecutionResult> {
  const fail = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
  const environmentIo = input.boundTarget ? { ...input.environmentIo, run: input.boundTarget.run } : input.environmentIo;
  const targetPath = input.boundTarget ? posix : { basename, dirname, join, resolve };
  const platform = input.platform ?? process.platform;
  const signal = input.signal ?? input.operation.signal;
  const isCurrent = async () => !signal.aborted && await input.isCurrent() && !signal.aborted;
  const retired = () => fail(signal.aborted ? 'cancelled' : 'machine_admission_changed');
  const operationId = input.operation.operationAcceptance?.operationId ?? input.operation.actionRequestId;
  if (signal.aborted) return fail('cancelled');
  if (!operationId || !input.requesterAccountId) return fail('machine_setup_operation_unavailable');
  if (!await isCurrent()) return retired();
  const hostEnv = Object.fromEntries(Object.entries(input.hostEnvironment ?? process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  const attachment = { kind: 'machineSetup' as const, serverId: input.homeId, machineId: input.machineId,
    ...(input.preset ? { preset: input.preset } : {}), ...(input.managedId ? { managedId: input.managedId } : {}) };
  input.operation.operationOwnerUpdate.update({ domainRef: attachment });
  let refreshDaemonGroups: Parameters<NonNullable<ProjectSetupOperationContext['restartUserServices']>>[0] | undefined;
  if (input.plans.length) {
    const plans = input.plans.map(plan => ({ plan }));
    const applied: { entries: typeof plans; result: MachineSetupApplyResultV1 }[] = [];
    let daemonRestartRequired = false;
    const verificationOnly = !input.boundTarget && input.plans.every(plan => plan.basis.kind === 'setup')
      && machineSetupPlansAreSatisfiedV1(input.plans);
    const requiresAdministrator = !verificationOnly && machineSetupPlansRequireAdministratorV1(input.plans);
    const daemonArchivePlans = requiresAdministrator && !input.boundTarget
      ? plans.filter(({ plan }) => plan.steps.every(isDaemonManagedArchive))
      : [];
    const elevatedPlans = plans.filter(entry => !daemonArchivePlans.includes(entry));
    if ((requiresAdministrator || input.boundTarget)
      && elevatedPlans.some(({ plan }) => plan.steps.some(isDaemonManagedArchive))) {
      return fail('cloudflared_daemon_setup_required');
    }
    if (input.boundTarget && requiresAdministrator && !input.boundTarget.administrator) return fail('admin_access_unavailable');
    if (requiresAdministrator && !input.boundTarget) {
      if (!input.elevation) return fail('admin_access_unavailable');
      const { elevation, readDaemonProof } = input;
      const refusedAdministrator = (reason: string, failure?: MachineElevationFailureV1): ActionExecuteFailure => {
        const code = reason === 'plan_stale' ? 'plan_changed'
          : reason === 'required_fact_unavailable' && failure ? failure.kind : reason;
        return { ok: false, errorCode: code,
          error: code === 'mode_none'
            ? 'Machine administrator access is disabled. Configure administrator access on this Machine, then review and retry.'
            : failure?.remedy ?? code,
          ...(failure ? { details: { kind: 'machineSetup', failure } } : {}) };
      };
      const firewallPlans = elevatedPlans.filter(({ plan }) => changesFirewall(plan));
      const ordinaryPlans = elevatedPlans.filter(entry => !firewallPlans.includes(entry));
      // One wish asks for the password once: the firewall's part gets the answer that the first part worked with.
      let answer: ReturnType<NonNullable<typeof elevation.prompt>> | undefined;
      const prompt: typeof elevation.prompt = elevation.prompt && (question => answer = elevation.prompt!(question));
      const promptAgain: typeof elevation.prompt = elevation.prompt && (question => {
        const given = answer ?? elevation.prompt!(question);
        answer = undefined;
        return given;
      });
      // Both parts report their steps at the place the reviewed list gives them.
      const elevationFor = (part: typeof elevatedPlans): typeof elevation => part.length === plans.length ? elevation : { ...elevation,
        prompt: firewallPlans.length && ordinaryPlans.length ? part === firewallPlans ? promptAgain : prompt : elevation.prompt,
        emit(event) {
          const data = event.data as { planIndex?: unknown } | undefined;
          elevation.emit?.(typeof data?.planIndex === 'number' && part[data.planIndex]
            ? { ...event, data: { ...data, planIndex: plans.indexOf(part[data.planIndex]!) } } : event);
        } };
      let archiveFailure: ActionExecuteFailure | undefined;
      const elevated = ordinaryPlans.length ? await runElevatedEffect({ machineId: input.machineId, operationId, signal,
        effect: { kind: 'setupOperation', plans: ordinaryPlans },
        ...(input.onTailnetMembershipDispatch ? { onTailnetMembershipDispatch: input.onTailnetMembershipDispatch } : {}),
        onSetupApplied: result => { applied.push({ entries: ordinaryPlans, result }); },
        onSetupFailed: result => { archiveFailure = readArchiveInstallFailure(result); },
      }, elevationFor(ordinaryPlans)) : { outcome: 'applied' as const };
      if (elevated.outcome === 'applied' && firewallPlans.length) {
        // The firewall is kept only while the Home reaches this computer, so it starts on a working connection.
        const reconnected = await input.settleTailnetReconnect?.();
        const changed = await executeRetainedSshTransition({ machineId: input.machineId, installationId: elevation.installationId,
          operationId, signal, native: native!, plans: firewallPlans, readDaemonProof: readDaemonProof!,
          elevation: { ...elevationFor(firewallPlans), ...reconnected }, onSetupApplied: result => { applied.push({ entries: firewallPlans, result }); } });
        if (changed.status !== 'applied' && changed.status !== 'unchanged') {
          const failure = changed.failure;
          if (failure?.kind !== 'daemon_reachability_unavailable') return refusedAdministrator(changed.errorCode ?? changed.status, failure);
          return { ok: false, errorCode: failure.reason, error: failure.reason, details: { status: changed.status, failure,
              ...(changed.recovery ? { recovery: changed.recovery } : {}), ...(changed.restoration ? { restoration: changed.restoration } : {}),
              remedy: changed.status === 'rolledBack'
                ? 'With the firewall on, your Home could not reach this computer. The firewall change was undone. Check this computer’s connection to your Home, then try again.'
                : 'With the firewall on, your Home could not reach this computer, and undoing the change is not confirmed. Check the firewall on this computer before you try again.' } };
        }
      }
      if (elevated.outcome !== 'applied') {
        if (archiveFailure) return archiveFailure;
        return refusedAdministrator(elevated.outcome === 'not_applied' ? elevated.reasonCode : elevated.outcome,
          'failure' in elevated ? elevated.failure : undefined);
      }
    }
    const localPlans = requiresAdministrator && !input.boundTarget ? daemonArchivePlans : plans;
    if (localPlans.length) {
      const onProgress: NonNullable<Parameters<typeof applyMachineSetupEffectPlans>[0]['onProgress']> = event => input.emit?.({ type: 'machine.setup.progress', stepId: event.stepId,
        data: { phase: event.phase, status: event.status, planIndex: plans.indexOf(localPlans[event.planIndex]!),
          ...(event.reason ? { reason: event.reason } : {}) } });
      if (input.boundTarget && !input.boundTarget.applyPlans) return fail('machine_setup_operation_unavailable');
      const result = input.boundTarget
        ? await input.boundTarget.applyPlans!(input.plans, signal, onProgress)
        : await applyMachineSetupEffectPlans({ plans: localPlans, signal, verificationOnly,
        backend: createMachineSetupNativeBackend({ signal, platform,
          cloudflaredArchive: createCloudflaredArchiveEffects({ signal, platform }),
          chromeForTestingArchive: createChromeForTestingArchiveEffects({ signal, platform }), run: async command => {
          signal.throwIfAborted();
          const env = input.produceProcessEnvironment ? (await input.produceProcessEnvironment({ ...hostEnv, ...command.env }, signal)).environment : command.env;
          return runMachineSetupNativeCommand({ ...command, ...(env ? { env } : {}) }, { terminateOnAbort: terminateProcessTree });
        } }),
        onProgress,
      });
      input.emit?.({ type: 'machine.setup.result', data: result });
      daemonRestartRequired ||= result.daemonRestartRequired;
      if (result.status === 'applied') applied.push({ entries: localPlans, result });
      if (result.status !== 'applied') {
        if (signal.aborted) return fail('cancelled');
        const archiveFailure = readArchiveInstallFailure(result);
        if (archiveFailure) return archiveFailure;
        const code = result.status === 'plan_changed' ? 'plan_changed' : result.failure?.kind ?? result.reason ?? result.status;
        return { ok: false, errorCode: code, error: code,
          ...(result.failure ? { details: { kind: 'machineSetup', failure: result.failure } } : {}) };
      }
    }
    if (signal.aborted) return fail('cancelled');
    if (applied.length) {
      daemonRestartRequired ||= applied.some(({ result }) => result.daemonRestartRequired);
      const initialPresence: NonNullable<MachineSetupApplyResultV1['initialPresence']>[number][] = plans.map(() => 'unknown');
      const sshHostKeys = applied.flatMap(({ entries, result }) => {
        for (const [index, presence] of (result.initialPresence ?? []).entries()) {
          initialPresence[plans.indexOf(entries[index]!)] = presence;
        }
        return (result.sshHostKeys ?? []).map(key => ({ ...key, planIndex: plans.indexOf(entries[key.planIndex]!) }));
      });
      input.onSetupApplied?.(input.plans, { ...applied[0]!.result, daemonRestartRequired,
        completedStepIds: applied.flatMap(({ result }) => result.completedStepIds),
        ...(applied.some(({ result }) => result.initialPresence) ? { initialPresence } : {}),
        ...(sshHostKeys.length ? { sshHostKeys } : {}) });
    }
    // There is no guest daemon in a bound target whose groups need refreshing.
    const requiredStep = input.boundTarget ? null
      : await readMachineSetupSessionRefreshRequirement(input.plans, input.groupRefreshNative, daemonRestartRequired);
    if (requiredStep) {
      const elevation = input.elevation;
      // Scripts need the new groups before they run. Managed creation also
      // owns a Home report bound to the admitting invocation. Both use the
      // explicit refresh remedy when their invocation cannot span the restart.
      if (!input.managedId && !input.sources.some(source => source.scripts?.some(script => script.body))
        && requiredStep.scope === 'userServices' && elevation && input.operation.restartUserServices) {
        const step = buildUserManagerGroupRefreshStep(input.groupRefreshNative?.user ?? userInfo());
        const basis = input.plans[0]!.basis;
        // The restart stops this daemon. The operation owner retains the
        // completed native result for the replacement receiver to settle.
        refreshDaemonGroups = async () => {
          const result = await runElevatedMachineSetupIntent({ machineId: input.machineId, operationId,
            signal, basis, steps: [step] }, elevation);
          return result.outcome;
        };
      } else return { ok: false, errorCode: 'requires_session_refresh',
        error: describeMachineSetupSessionRefresh(requiredStep), details: { requiredStep } };
    }
  }
  let terminalId: string | undefined;
  const terminals: { install?: string; setup?: string } = {};
  let env: Readonly<Record<string, string>> = hostEnv;
  const run = async (phase: string, command: string, args: readonly string[], launchEnv: Readonly<Record<string, string>>, failureCode: string, step?: number): Promise<ActionExecuteResult> => {
    if (signal.aborted) return fail('cancelled');
    if (input.produceProcessEnvironment) launchEnv = (await input.produceProcessEnvironment(launchEnv, signal)).environment;
    if (input.boundTarget) {
      input.operation.operationProgress.update({ phase, label: phase === 'install' ? 'Installing machine tools' : 'Setting up machine' });
      const result = await input.boundTarget.run({ command, args, cwd: input.userHomeDirectory, env: launchEnv, signal });
      if (phase === 'setup' && step !== undefined) input.onScriptExecuted?.(step);
      if (signal.aborted) return fail('cancelled');
      return result.exitCode === 0 ? { ok: true as const, result: { operationId } } : {
        ok: false as const, errorCode: failureCode, error: failureCode,
        details: { kind: 'finiteCommand', phase, ...(step === undefined ? {} : { step }), exitCode: result.exitCode, signal: null },
      };
    }
    if (!input.terminalSessions) return fail('machine_setup_operation_unavailable');
    const outcome = await executeHostFiniteTerminalProcess({ operation: input.operation, terminalSessions: input.terminalSessions,
      requesterAccountId: input.requesterAccountId, terminalCustody: input.terminalCustody,
      signal,
      terminalKey: `${operationId}:machineSetup:${phase}${step === undefined ? '' : `:${step}`}`, launch: { command, args, cwd: input.userHomeDirectory, env: launchEnv },
      progress: { phase, label: phase === 'install' ? 'Installing machine tools' : 'Setting up machine' }, failureCode,
      ...(step === undefined ? {} : { failureStep: step }),
      attachment: observation => {
        if (phase === 'install' || phase === 'setup') terminals[phase] = observation.terminalId;
        return { ...attachment, ...observation, terminals: { ...terminals } };
      } });
    if (outcome.kind === 'process_settled' && phase === 'setup' && step !== undefined) input.onScriptExecuted?.(step);
    terminalId = outcome.terminalId;
    if (outcome.kind === 'outcome_uncertain') onUnsettledNativeProcess();
    return outcome.result;
  };
  const toolchain = input.setup.toolchain ?? input.retainedToolchain;
  if (toolchain) {
    // Consumes the exact builtin B3 contract, not a guessed adapter command.
    const adapter = listMachineSetupAdaptersV1(platform).find(candidate => candidate.id === toolchain.adapterId);
    if (!adapter) return fail('native_adapter_not_characterized');
    // Mise v2026.10.4 crates/mise-util/src/env.rs (reexported by src/env.rs):
    // GLOBAL_CONFIG_FILE > CONFIG_FILE > CONFIG_DIR > XDG_CONFIG_HOME.
    const configured = hostEnv.MISE_GLOBAL_CONFIG_FILE || hostEnv.MISE_CONFIG_FILE;
    const configDirectory = hostEnv.MISE_CONFIG_DIR || targetPath.join(hostEnv.XDG_CONFIG_HOME || targetPath.join(input.userHomeDirectory, '.config'), 'mise');
    const configPath = targetPath.resolve(input.userHomeDirectory, expandHomeDirPath(configured || targetPath.join(configDirectory, adapter.globalEnvironment.configFile), hostEnv, platform));
    if (input.setup.toolchain) {
      const tool = await environmentIo.resolveTool(adapter.id, signal);
      if (signal.aborted) return fail('cancelled');
      if (!tool) return fail('native_tool_unavailable');
      if (tool.version !== adapter.nativeVersion) return fail('native_version_not_characterized');
      try {
        if (input.boundTarget) await input.boundTarget.writeConfiguration(configPath, toolchain.config, signal);
        else {
          await mkdir(targetPath.dirname(configPath), { recursive: true });
          if (signal.aborted) return fail('cancelled');
          await writeFile(configPath, toolchain.config, 'utf8');
        }
      }
      catch { return fail('machine_setup_configuration_failed'); }
      if (signal.aborted) return fail('cancelled');
      const installed = await run('install', tool.executablePath, [...(tool.args ?? []), ...adapter.globalEnvironment.installArgs],
        { ...hostEnv, MISE_OVERRIDE_CONFIG_FILENAMES: configPath }, 'machine_setup_install_failed');
      if (!installed.ok) return installed;
      if (signal.aborted) return fail('cancelled');
    }
    const produced = await prepareProjectNativeToolchain({ selection: { kind: 'toolchain', tool: adapter.id, configPath: targetPath.basename(configPath) },
      configurationContent: toolchain.config,
      root: targetPath.dirname(configPath), cwd: input.userHomeDirectory, env: hostEnv, platform, signal,
      io: { ...environmentIo, run: async request => {
        signal.throwIfAborted();
        return environmentIo.run(request);
      } } });
    if (signal.aborted) return fail('cancelled');
    if (produced.status !== 'ready') return fail(produced.kind === 'cancelled' ? 'cancelled' : produced.code);
    env = produced.env;
  }
  if (signal.aborted) return fail('cancelled');
  let scriptIndex = 0;
  for (const source of input.sources) for (const script of source.scripts ?? []) {
    const index = scriptIndex++;
    if (!script.body) continue;
    const progress = (status: 'started' | 'satisfied') => input.emit?.({ type: 'machine.setup.progress',
      stepId: machineSetupScriptStepId(index), data: { planIndex: input.plans.length, phase: 'apply', status } });
    progress('started');
    let secretEnv: Readonly<Record<string, string>> = {};
    if (source.secretRefs) {
      if (!input.secretEnvironment) return fail('saved_secret_unavailable');
      try { secretEnv = resolveSecretReferenceOverlayEnvironment({ ...input.secretEnvironment, secretReferenceOverlay: source.secretRefs }); }
      catch { return fail('saved_secret_unavailable'); }
    }
    const scriptEnvironment = { ...env, ...secretEnv };
    const check = script.check;
    const backend = check ? createMachineSetupNativeBackend({ signal, platform, run: async command => {
      signal.throwIfAborted();
      const result = await environmentIo.run({ command: command.executable, args: command.args,
        cwd: input.userHomeDirectory, env: { ...scriptEnvironment, ...command.env }, signal });
      return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr ?? '' };
    } }) : undefined;
    // Synthesize the existing checked-command arm without changing stored body
    // bytes or running them in the elevated/native command interpreter.
    const observe = check && backend ? () => backend.observe({ id: 'setupScript', kind: 'command',
      executable: check.executable, args: check.args,
      check: { executable: check.executable, args: check.args, unsatisfiedExitCodes: check.unsatisfiedExitCodes },
    }) : undefined;
    if (observe) {
      const observed = await observe();
      if (signal.aborted) return fail('cancelled');
      if (observed.status === 'satisfied') { input.onScriptCompleted?.(index); progress('satisfied'); continue; }
      if (observed.status !== 'drifted') return fail('machine_setup_script_check_unavailable');
    }
    const shell = resolveFiniteTerminalShell(script.body, hostEnv, platform);
    const setup = await run('setup', shell.file, shell.args, scriptEnvironment, 'machine_setup_setup_failed', index);
    if (!setup.ok) return setup;
    if (observe) {
      const verified = await observe();
      if (signal.aborted) return fail('cancelled');
      if (verified.status !== 'satisfied') return fail(verified.status === 'drifted'
        ? 'machine_setup_script_check_failed' : 'machine_setup_script_check_unavailable');
    }
    input.onScriptCompleted?.(index);
    progress('satisfied');
  }
  if (refreshDaemonGroups) {
    input.operation.operationProgress.update({ phase: 'setup', label: 'Restarting user services to finish Setup.' });
    const journalAccess = readSetupJournalRestartExpectation(input.plans, input.groupRefreshNative?.user?.username ?? userInfo().username);
    input.operation.restartUserServices?.(refreshDaemonGroups, ...journalAccess === undefined ? [] : [journalAccess]);
  }
  return { ok: true, result: { operationId, ...(terminalId ? { terminalId } : {}) } };
}
