import { homedir } from 'node:os';
import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';
import {
  checkMachineSetupEffectPlan, createMachineSetupNativeBackend, createNativeUpdatesSteps, createNativeUpdateHoldStep,
  observeNativeUpdates, readMachineSetupEffectPlanV1, runMachineSetupNativeCommand,
  type MachineSetupNativeCommand, type MachineSetupNativeCommandResult,
} from '@happier-dev/cli-common/machineSetup';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { MachineSetupUpdatesApplyInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { MachineRecipeStepV1, MachineSetupEffectPlanV1, MachineSetupPackageHoldV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { MachineSetupObservationV1 } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import type { ApiMachineClient } from '@/api/apiMachine';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { OwnerRemainderPort } from '@/daemon/processes/endOwnerRemainder';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { createProjectNativeInvocationCustody, type ProjectSetupOperationContext } from '@/workspaces/projectSetup/projectSetupExecution';
import { logger } from '@/ui/logger';
import { resolveCloudflaredStableRelease } from '@/packagedRuntime/installables/sourceAdapters/cloudflared';
import { resolveRailpackStableRelease } from '@/packagedRuntime/installables/sourceAdapters/railpack';
import { createChromeForTestingArchiveEffects } from './chromeForTestingArchiveEffects';
import { createCloudflaredArchiveEffects } from './cloudflaredArchiveEffects';
import { createCoderPackageEffects } from './coderPackageEffects';
import { createRailpackArchiveEffects } from './railpackArchiveEffects';
import { resolveMachineEffectCli } from '../adminAccess/machineEffectCli';
import { applyMachineSetupUpdates } from './applyMachineSetup';
import { machineSetupTargetUnavailable, type MachineSetupInstallation } from './machineSetupHomeRequest';

/** Exact candidate versions use the incumbent package checker and plan digest. */
export async function prepareMachineSetupUpdatesPlanV1(params: Readonly<{
  machineId: string;
  scope: 'security' | 'all';
  hold?: MachineSetupPackageHoldV1;
  runNative?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult>;
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
  observationOnly?: boolean;
}>): Promise<Readonly<{
  observation: NonNullable<MachineSetupObservationV1['updates']>;
  plan?: MachineSetupEffectPlanV1;
}>> {
  const run = (command: MachineSetupNativeCommand) => (params.runNative ?? runMachineSetupNativeCommand)({
    ...command, ...(params.signal ? { signal: params.signal } : {}),
  });
  const target = { platform: params.platform ?? process.platform, arch: process.arch, signal: params.signal };
  const coderPackage = createCoderPackageEffects({ ...target, run });
  const chromeForTestingArchive = createChromeForTestingArchiveEffects(target);
  const backend = createMachineSetupNativeBackend({ ...target, run, coderPackage, chromeForTestingArchive,
    railpackArchive: createRailpackArchiveEffects(target), cloudflaredArchive: createCloudflaredArchiveEffects(target) });
  const observed = await observeNativeUpdates({
    run: (executable, args, env) => run({ executable, args, ...(env ? { env } : {}) }),
    platform: target.platform,
  });
  const holdStep = params.hold && observed.candidates ? createNativeUpdateHoldStep(observed.candidates, params.hold) : null;
  if (params.hold && !holdStep) return { observation: observed.observation };
  let steps: MachineRecipeStepV1[] = holdStep ? [holdStep]
    : observed.candidates ? [...createNativeUpdatesSteps({ scope: params.scope, candidates: observed.candidates })] : [];
  let observation = observed.observation;
  if (!params.hold) {
    type RecipeTool = Extract<MachineRecipeStepV1, { kind: 'cloudflaredArchive' | 'railpackArchive' | 'coderPackage' }>;
    const candidates: readonly Readonly<{ step: RecipeTool; stable(): Promise<Readonly<{ version: string }>> }>[] = [
      { step: { id: 'update-cloudflared', kind: 'cloudflaredArchive', version: 'latest' },
        stable: () => resolveCloudflaredStableRelease(target) },
      { step: { id: 'update-railpack', kind: 'railpackArchive', version: 'latest' },
        stable: () => {
          if (target.arch !== 'x64' && target.arch !== 'arm64') throw new Error('Unsupported Railpack architecture');
          return resolveRailpackStableRelease(target.arch, target.signal);
        } },
      { step: { id: 'update-coder', kind: 'coderPackage' }, stable: coderPackage.readStableRelease },
    ];
    const checks = await Promise.allSettled([
      ...candidates.map(async ({ step, stable }) => {
        const current = await backend.observe(step);
        const installed = step.kind === 'coderPackage' ? current.facts.releaseVersion : current.facts.version;
        if (current.status !== 'satisfied' || typeof installed !== 'string') return null;
        const { version } = await stable();
        return { update: compareSemVer(installed, version) === -1 ? { ...step, updateTo: version } : null };
      }),
      chromeForTestingArchive.checkForUpdate(),
    ]);
    params.signal?.throwIfAborted();
    const checkedTools = checks.flatMap(check => check.status === 'fulfilled' && check.value ? [check.value] : []);
    const available = checkedTools.flatMap<MachineRecipeStepV1>(check => check.update ? [check.update] : []);
    const incomplete = checks.some(check => check.status === 'rejected');
    if (observation.status === 'unsupported') {
      if (incomplete) observation = { ...observation, status: 'unavailable', reason: 'required_fact_unavailable' };
      else if (checkedTools.length && !observed.candidates) observation = { status: 'satisfied', pendingAll: 0, checkedAt: Date.now() };
    }
    if (incomplete && observation.pendingAll === 0) {
      // A maker that doesn't answer leaves only its own tool unknown: what the operating system said stands, but
      // nobody can say that nothing at all is waiting.
      const { pendingAll: _unknown, ...known } = observation;
      observation = known;
    }
    if (available.length) {
      observation = { ...observation, status: 'drifted', pendingAll: (observation.pendingAll ?? 0) + available.length };
      if (params.scope === 'all') steps = [...steps, ...available];
    }
  }
  if (params.observationOnly || (!steps.length && !observed.candidates)) return { observation };
  const plan = await checkMachineSetupEffectPlan({ basis: { kind: 'updates', machineId: params.machineId, scope: params.scope,
    ...(params.hold ? { hold: params.hold } : {}) },
    steps, backend,
  });
  return { observation, plan };
}

/** Updates change installed packages, never the Machine's desired setup copies. */
export function createMachineSetupUpdatesAction(params: Readonly<{
  apiMachine: ApiMachineClient;
  machineId: string;
  homeId: string;
  installation: MachineSetupInstallation;
  ownerRemainder?: OwnerRemainderPort;
  /** This daemon acts on the Machine's own "Automatically" choice, so no person's Action request exists to present. */
  standingGrant?: true;
}>): (request: Readonly<{
  input: MachineSetupUpdatesApplyInputV1;
  context: RpcActionExecutorContext;
  signal?: AbortSignal;
}>) => Promise<unknown> {
  return async ({ input, context, signal }) => {
    const fail = (code: string): ActionExecuteResult => ({ ok: false, errorCode: code, error: code });
    const lifetime = signal ?? context.signal ?? new AbortController().signal;
    if (input.machineId !== params.machineId || input.homeId !== params.homeId) return fail('target_mismatch');
    if (lifetime.aborted) return fail('cancelled');
    if (!context.externalActionExecutionAuthorization && !params.standingGrant) return fail('admission_unavailable');
    const admission = context.machineAdmission;
    if (admission && (admission.machineId !== params.machineId || admission.installationId !== params.installation.installationId
      || !context.verifyMachineAdmissionCurrent)) return fail('machine_admission_changed');
    let runtimeRefusal: Parameters<typeof machineSetupTargetUnavailable>[1];
    const runtime = await params.apiMachine.resolveMachineSetupRuntime({ signal: lifetime,
      onUnavailable: reason => { runtimeRefusal = reason; },
      ...(admission ? { machineAdmission: admission } : {}),
      ...(context.verifyMachineAdmissionCurrent ? { verifyMachineAdmissionCurrent: context.verifyMachineAdmissionCurrent } : {}),
    });
    if (!runtime || runtime.machineId !== params.machineId || !runtime.isCurrent || !await runtime.isCurrent())
      return machineSetupTargetUnavailable('installed_runtime', runtimeRefusal);
    const terminalSessions = params.apiMachine.getFiniteTerminalSessions();
    if (!terminalSessions) return machineSetupTargetUnavailable('finite_terminal');
    const custodianAccountId = readAccountIdFromToken(runtime.credentials.token);
    if (!custodianAccountId || admission && admission.custodianAccountId !== custodianAccountId) return fail('credential_unavailable');
    const requesterAccountId = admission?.actorAccountId ?? custodianAccountId;
    const run = async (operation: ProjectSetupOperationContext): Promise<ActionExecuteResult> => {
      const cancellationSignal = AbortSignal.any([operation.signal, lifetime]);
      const custody = createProjectNativeInvocationCustody(operation);
      let nativeStarted = false;
      try {
        const reviewed = readMachineSetupEffectPlanV1(input.plan);
        // A standalone hold already names the exact package and native manager.
        // Recheck that operand here and publish the full update census after settlement.
        const planned = reviewed?.basis.kind === 'updates' && reviewed.basis.hold
          ? { plan: await checkMachineSetupEffectPlan({
            basis: { ...reviewed.basis, machineId: params.machineId, scope: input.scope },
            steps: reviewed.steps,
            backend: createMachineSetupNativeBackend({ signal: cancellationSignal }),
          }) }
          : await prepareMachineSetupUpdatesPlanV1({ machineId: params.machineId, scope: input.scope, signal: cancellationSignal });
        if (cancellationSignal.aborted) return fail('cancelled');
        if (!planned.plan) {
          const reason = 'observation' in planned ? planned.observation.reason : undefined;
          return fail(reason ?? 'required_fact_unavailable');
        }
        if (!reviewed || reviewed.planDigest !== planned.plan.planDigest) return fail('plan_changed');
        const isActive = async () => !cancellationSignal.aborted;
        const administrator = params.apiMachine.captureMachineAdminAccess();
        const io = createProjectNativeIo({ ownerRemainder: params.ownerRemainder }).environmentIo.createInvocation({
          signal: cancellationSignal, retainCapture: custody.retain,
        });
        nativeStarted = true;
        return await applyMachineSetupUpdates({ homeId: input.homeId, machineId: input.machineId,
          plan: planned.plan, requesterAccountId, userHomeDirectory: homedir(), operation, signal: cancellationSignal,
          terminalSessions, environmentIo: io,
          settleNative: () => custody.release(), isCurrent: isActive,
          elevation: { ...administrator, installationId: params.installation.installationId,
            ...resolveMachineEffectCli(), verifyCurrent: isActive },
        });
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code : cancellationSignal.aborted ? 'cancelled' : 'machine_setup_apply_failed';
        return { ok: false, ...normalizeActionExecutorThrownError(error, 'machines.setup.updates.apply'), errorCode: code };
      } finally {
        try { await custody.release(); }
        finally {
          custody.dispose();
          if (nativeStarted) {
            try { await params.apiMachine.refreshMachineSetupUpdates(); }
            catch { logger.warn('[machineSetupUpdates] Failed to refresh update facts after native settlement'); }
          }
        }
      }
    };
    const result = context.operationAcceptance && context.operationOwnerUpdate ? await run({ ...context,
      actionRequestId: context.actionRequestId ?? undefined,
      resumeActionRequest: context.resumeActionRequest === true ? true : undefined,
      signal: context.signal ?? lifetime, operationOwnerUpdate: context.operationOwnerUpdate,
      operationProgress: context.operationProgress ?? { update() {} },
    }) : await params.apiMachine.observeActionExecution({ actionId: 'machines.setup.updates.apply', input,
      actionRequestId: context.actionRequestId ?? undefined, rpcContext: context, execute: run,
    });
    return result.ok ? result.result : result;
  };
}
