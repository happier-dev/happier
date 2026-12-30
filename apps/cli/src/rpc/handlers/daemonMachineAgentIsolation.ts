import { MACHINE_AGENT_ISOLATION_ACTION_IDS } from '@happier-dev/protocol/actions/specs/machine/agentIsolationActionIdsV1';
import { MACHINE_AGENT_ISOLATION_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/machine/agentIsolation';
import { MachineAgentIsolationPreviewResultV1Schema, MachineAgentIsolationSetResultV1Schema, type MachineAgentIsolationSetResultV1, MachineAgentIsolationOwnStatusV1Schema, type MachineAgentIsolationOwnStatusV1, agentIsolationMetadataFieldV1, readMachineAgentIsolationPolicyV1, resolveMachineAgentExecutionPlacementV1, type MachineAgentIsolationStatusV1, type MachineAgentIsolationPolicyV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import type { MachineElevatedResultV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { mutateMachineMetadataFieldV1, type MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { projectMachineAgentIsolationUnavailableStatusV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { doesMachineRpcTargetMatchAdmission } from '@/api/machine/machineRpcAuthorization';
import type { AgentIsolationSnapshot } from '@/daemon/agentIsolation/agentIsolationPolicy';
import { prepareAgentIsolationEffectsResult, resolveAgentIsolationEffectIntent, type AgentIsolationEffectDependencies,
  type PreparedAgentIsolationEffects } from '@/daemon/agentIsolation/agentIsolationProvisioner';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { compareMachineSetupEffectPlansV1 } from '@happier-dev/cli-common/machineSetup';
import { logger } from '@/ui/logger';
import { runElevatedEffect, runElevatedMachineSetupIntent } from '@/machines/adminAccess/runElevatedEffect';
import { startAttendedMachineTask, waitForAttendedMachineTask } from '@/machines/adminAccess/attendedMachineTask';
import { observeAgentIsolationNativeReadiness, readAgentIsolationTailscaleReadiness } from '@/daemon/agentIsolation/agentIsolationReadiness';
import { resolveAgentIsolationSharedLaunchCli } from '@/daemon/agentIsolation/memberCliRuntime';
import { machineNativeEffectAdmission, MachineNativeEffectAdmissionError } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { selectHostRequesterExecutionIdentity, isHostRequesterUnrestrictedOwner, resolveHostRequesterAgentExecutionIdentity,
  type HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';

type MachineElevatedNotAppliedResultV1 = Extract<MachineElevatedResultV1, { outcome: 'not_applied' }>;

export function registerDaemonMachineAgentIsolationRpcHandlers(rpc: RpcHandlerRegistrar, options: Readonly<{
  target: () => Readonly<{ serverId: string; machineId: string; installationId: string; custodianAccountId: string }> | null;
  read: () => AgentIsolationSnapshot;
  /** Authenticated connection's held canonical Home, never a saved-profile id or network lookup. */
  readCanonicalHomeServerIdentityId?: () => string | null;
  captureMetadataPort?: () => MachineMetadataFieldPortV1;
  effects?: AgentIsolationEffectDependencies;
  runActionOperation?: NonNullable<ActionExecutorDeps['runActionOperation']>;
  /** Exact own read at P11's native readiness owner. It must not provision,
   * publish status, scan members or promote account/binding existence to separation. */
  inspectOwn?: (input: Readonly<{
    requesterIdentity: Extract<HostRequesterExecutionIdentity, { kind: 'isolated' }>;
    homeServerIdentityId: string;
    signal?: AbortSignal;
  }>) => Promise<Exclude<MachineAgentIsolationOwnStatusV1, { protection: 'trusted_administrator' }>>;
}>): void {
  for (const actionId of MACHINE_AGENT_ISOLATION_ACTION_IDS) {
    const run = async (raw: unknown, context?: RpcHandlerContext, onEffectAdmitted?: () => void) => {
      const request = MACHINE_AGENT_ISOLATION_ACTION_INPUT_SCHEMAS[actionId].parse(raw);
      const target = options.target();
      const homeServerIdentityId = options.readCanonicalHomeServerIdentityId?.() ?? null;
      const matches = () => {
        const current = options.target();
        const admission = context?.machineAdmission;
        return !!target && !!current && !!admission && !context?.signal.aborted
          && current.serverId === target.serverId && current.machineId === target.machineId
          && current.installationId === target.installationId && current.custodianAccountId === target.custodianAccountId
          && (request.serverId === undefined || request.serverId === current.serverId || request.serverId === homeServerIdentityId)
          && (actionId === 'machines.agentIsolation.status' || admission.role === 'manage')
          && doesMachineRpcTargetMatchAdmission(request, admission, current);
      };
      const verify = async () => matches() && (actionId === 'machines.agentIsolation.preview'
        || !!context?.verifyMachineAdmissionCurrent && await context.verifyMachineAdmissionCurrent()) && matches();
      const assertCurrentAdmission = async () => {
        if (!await verify()) throw new RpcError('Current Machine admission is required', RPC_ERROR_CODES.FORBIDDEN);
      };
      await assertCurrentAdmission();
      const snapshot = options.read();
      const readOwnStatus = async (snapshot: AgentIsolationSnapshot): Promise<MachineAgentIsolationOwnStatusV1> => {
        const bootstrap = context?.requesterSessionBootstrap;
        const personIdentity = selectHostRequesterExecutionIdentity({ rpcContext: context,
          hostHomeServerIdentityId: homeServerIdentityId, hostCustodianAccountId: target!.custodianAccountId,
          hostExecutionTarget: target!, ...(bootstrap ? { sessionRequester: bootstrap.attribution,
            sessionRequesterHomeServerIdentityId: bootstrap.homeServerIdentityId,
            sessionCustodianAccountId: target!.custodianAccountId } : {}) });
        const identity = resolveMachineAgentExecutionPlacementV1({ policy: snapshot, platform: process.platform }) === 'member'
          ? resolveHostRequesterAgentExecutionIdentity(personIdentity) : personIdentity;
        let result: MachineAgentIsolationOwnStatusV1;
        if (identity.kind === 'unknown' || !homeServerIdentityId) result = { protection: 'unavailable',
          status: { kind: 'unavailable', code: 'metadata_unavailable' } };
        else if (isHostRequesterUnrestrictedOwner(identity)) result = { protection: 'trusted_administrator', status: snapshot.status };
        else if (snapshot.status.kind === 'unavailable'
          && (snapshot.status.code === 'metadata_unavailable' || snapshot.status.code === 'unsupported_platform'))
          result = { protection: 'unavailable', status: snapshot.status };
        else if (!snapshot.enabled) result = { protection: 'setup_pending', status: { kind: 'disabled' } };
        else if (snapshot.status.kind === 'applying') result = { protection: 'setup_pending', status: snapshot.status };
        else if (identity.kind === 'isolated' && options.inspectOwn) result = await options.inspectOwn({
          requesterIdentity: identity, homeServerIdentityId, signal: context?.signal });
        else if (snapshot.status.kind === 'unavailable') result = { protection: 'unavailable', status: snapshot.status };
        else if (snapshot.status.kind !== 'effective') result = { protection: 'setup_pending', status: snapshot.status };
        else result = { protection: 'shared_user', status: snapshot.status };
        // The finite read already passed ingress. Cancellation stays local;
        // no second Home check or setup/materialization is part of status.
        context?.signal.throwIfAborted();
        return MachineAgentIsolationOwnStatusV1Schema.parse(result);
      };
      if (actionId === 'machines.agentIsolation.status') return await readOwnStatus(snapshot);
      // Shared native setup cannot qualify a person's retained member binding.
      // Repair and own-status consume the same launch-identity observation.
      const qualifyMemberStatus = async (status: Exclude<MachineAgentIsolationOwnStatusV1['status'], { kind: 'member_not_prepared' }>,
        policy: MachineAgentIsolationPolicyV1) => {
        if (status.kind !== 'effective' || !('agentUser' in status)
          || resolveMachineAgentExecutionPlacementV1({ policy, platform: process.platform }) !== 'member') return status;
        const own = await readOwnStatus({ ...policy, status });
        // First Session launch creates the member. Until then, report Machine setup.
        return own.status.kind === 'member_not_prepared' ? status : own.status;
      };
      const desired = actionId === 'machines.agentIsolation.preview'
        ? MACHINE_AGENT_ISOLATION_ACTION_INPUT_SCHEMAS['machines.agentIsolation.preview'].parse(raw)
        : MACHINE_AGENT_ISOLATION_ACTION_INPUT_SCHEMAS['machines.agentIsolation.set'].parse(raw);
      const desiredPolicy: MachineAgentIsolationPolicyV1 = { enabled: desired.enabled,
        ...(desired.enabled && desired.memberProvisioning ? { memberProvisioning: desired.memberProvisioning } : {}) };
      const unavailable = () => MachineAgentIsolationPreviewResultV1Schema.parse({
        kind: 'unavailable', status: snapshot.status.kind === 'unavailable' ? snapshot.status
          : { kind: 'unavailable', code: 'provisioning_unavailable' },
      });
      const effects = options.effects;
      if (!effects || !options.captureMetadataPort) return actionId === 'machines.agentIsolation.preview' ? unavailable()
        : MachineAgentIsolationSetResultV1Schema.parse({ kind: 'failed', code: 'unavailable' });
      const port = options.captureMetadataPort();
      const acceptance = context?.localActionContext?.operationAcceptance;
      // Preview's finite native check needs correlation, but a mutation may only
      // expose an operation id created by the retained operation owner.
      const operationId = acceptance?.actionId === actionId ? acceptance.operationId
        : actionId === 'machines.agentIsolation.preview'
          ? context?.localActionContext?.actionRequestId ?? context?.transportRequestId : undefined;
      // A review never waits for an administrator: under Ask it names the effects, and the confirmed change asks once.
      const prepareResult = (expectedPolicy?: MachineAgentIsolationPolicyV1, checkedPlan?: PreparedAgentIsolationEffects['setupPlan']) => prepareAgentIsolationEffectsResult({ machineId: request.machineId,
        enabled: desired.enabled, port, status: options.read().status, operationId, signal: context?.signal,
        allowPrompt: false, ...(checkedPlan ? { checkedPlan } : {}),
        ...(desired.memberProvisioning ? { memberProvisioning: desired.memberProvisioning } : {}),
        verifyCurrent: verify, ...(expectedPolicy ? { expectedPolicy } : {}) }, effects);
      if (actionId === 'machines.agentIsolation.preview') {
        const tailscaleRefusal = desired.enabled ? await readAgentIsolationTailscaleReadiness({
          system: effects.nativeReadiness?.system, signal: context?.signal,
        }) : undefined;
        if (tailscaleRefusal) return MachineAgentIsolationPreviewResultV1Schema.parse({ kind: 'unavailable', status: tailscaleRefusal });
        const prepared = await prepareResult().catch(() => null);
        const preview = MachineAgentIsolationPreviewResultV1Schema.parse(prepared && 'preview' in prepared
          ? prepared.preview : prepared ?? unavailable());
        // Reinstall withdraws runtime proof, not native setup. An explicit CHECK
        // can qualify that unknown shared identity without repeating APPLY.
        const pendingStatus = prepared && 'preview' in prepared && agentIsolationMetadataFieldV1.equal(prepared.preview.policy, desiredPolicy)
          ? prepared.pendingStatus : undefined;
        const readiness = !pendingStatus && preview.kind === 'ready' && preview.status.kind === 'unavailable'
          && preview.status.code === 'provisioning_unavailable'
          && agentIsolationMetadataFieldV1.equal(preview.policy, desiredPolicy)
          && resolveMachineAgentExecutionPlacementV1({ policy: preview.policy, platform: effects.platform }) === 'sharedAgent'
          && (!preview.plan.requiresAdmin || prepared && 'preview' in prepared && prepared.attended) && preview.plan.sessionsToReplace === 0 && effects.nativeReadiness
          ? await observeAgentIsolationNativeReadiness({ installedCli: resolveAgentIsolationSharedLaunchCli(effects),
            roots: preview.plan.roots.map(root => root.path), signal: context?.signal,
            privateRoots: effects.nativeReadiness.privateRoots, system: effects.nativeReadiness.system }) : undefined;
        const status = pendingStatus ?? readiness?.status;
        if (!await verify()) throw new RpcError('Current Machine admission is required', RPC_ERROR_CODES.FORBIDDEN);
        if (status) {
          await effects.publishStatus(status);
          return MachineAgentIsolationPreviewResultV1Schema.parse({ ...preview,
            status: await qualifyMemberStatus(status, desiredPolicy),
            ...(readiness?.workspacePath ? { workspacePath: readiness.workspacePath } : {}) });
        }
        // A review that couldn't finish checked nothing: where isolation is on, it changes no answer Agents start by.
        if (preview.kind === 'unavailable' && !options.read().enabled)
          await effects.publishStatus(projectMachineAgentIsolationUnavailableStatusV1(preview));
        return preview.kind === 'ready'
          ? { ...preview, status: await qualifyMemberStatus(preview.status, desiredPolicy) } : preview;
      }
      const mutation = MACHINE_AGENT_ISOLATION_ACTION_INPUT_SCHEMAS['machines.agentIsolation.set'].parse(raw);
      const failed = (code: 'cancelled' | 'denied' | 'locked' | 'invalid' | 'unavailable' | 'outcome_unknown',
        operationId?: string, setup?: MachineElevatedNotAppliedResultV1) =>
        MachineAgentIsolationSetResultV1Schema.parse({ kind: 'failed', code, ...(operationId ? { operationId } : {}),
          ...(setup ? { setup } : {}) });
      const requireReview = async (prepared: PreparedAgentIsolationEffects) => {
        await assertCurrentAdmission();
        context?.localActionContext?.operationOwnerUpdate?.update({ state: 'running', observation: {
          kind: 'review_required', code: 'agent_isolation_effect_changed', machineId: mutation.machineId,
          enabled: mutation.enabled, current: prepared.preview,
        } });
        return MachineAgentIsolationSetResultV1Schema.parse({ kind: 'plan_changed', ...(operationId ? { operationId } : {}), current: prepared.preview });
      };
      const before = await port.read();
      if (before.status !== 'ready') return failed(before.status);
      const previous = readMachineAgentIsolationPolicyV1(before.metadata);
      if (previous.status !== 'ready') return failed(previous.status);
      // Creation initializes an absent field; recovery preserves any policy
      // already selected, without replaying native effects or replacing Sessions.
      const creationDefault = !!(context?.localActionContext?.externalActionExecutionAuthorization?.binding.managedContinuation
        || context?.callerInputAuthorization?.binding.managedContinuation);
      if (creationDefault && previous.source === 'stored') {
        return MachineAgentIsolationSetResultV1Schema.parse({ kind: 'unchanged',
          metadataVersion: before.metadataVersion, status: await qualifyMemberStatus(options.read().status, previous.policy) });
      }
      if (!agentIsolationMetadataFieldV1.equal(previous.policy, mutation.expectedPolicy)
        && !agentIsolationMetadataFieldV1.equal(previous.policy, desiredPolicy)) return MachineAgentIsolationSetResultV1Schema.parse({
          kind: 'conflict', policy: previous.policy, metadataVersion: before.metadataVersion });
      const prepareReviewedBasis = () => prepareResult(mutation.expectedPolicy).catch(() => null);
      const needsReview = (basis: PreparedAgentIsolationEffects) => basis.preview.plan.planDigest !== mutation.expectedPlanDigest;
      const reviewBeforeRefusal = async () => {
        const basis = await prepareReviewedBasis();
        if (!basis || !('preview' in basis)) return failed('unavailable', basis?.setup ? operationId : undefined, basis?.setup);
        return needsReview(basis) ? await requireReview(basis) : null;
      };
      if (!operationId) return await reviewBeforeRefusal() ?? failed('unavailable');
      const applyReviewedPolicy = async () => {
        const tailscaleRefusal = mutation.enabled ? await readAgentIsolationTailscaleReadiness({
          system: effects.nativeReadiness?.system, signal: context?.signal,
        }) : undefined;
        if (tailscaleRefusal) {
          await assertCurrentAdmission();
          return MachineAgentIsolationSetResultV1Schema.parse({
            kind: 'failed', code: 'unavailable', operationId, status: tailscaleRefusal,
          });
        }
        // The reviewed effects stay current under the policy they were reviewed for.
        // The number of Sessions to replace is advisory.
        const matchesReviewedEffect = async (prepared: PreparedAgentIsolationEffects, currentPolicy: MachineAgentIsolationPolicyV1) => {
          const current = await port.read();
          if (current.status !== 'ready') return false;
          const policy = readMachineAgentIsolationPolicyV1(current.metadata);
          if (policy.status !== 'ready' || !agentIsolationMetadataFieldV1.equal(policy.policy, currentPolicy)) return false;
          const intent = await resolveAgentIsolationEffectIntent(mutation.enabled, effects, undefined, undefined,
            mutation.memberProvisioning).catch(() => null);
          if (!intent || prepared.setupPlan.basis.kind !== 'agentIsolation' || !prepared.setupPlan.basis.review) return false;
          const { sessionsToReplace: _sessionsToReplace, ...reviewed } = prepared.setupPlan.basis.review;
          return sameStrictJsonValue({ roots: intent.roots, ancestorAcls: intent.ancestorAcls,
              ...(mutation.enabled && mutation.memberProvisioning ? { memberProvisioning: mutation.memberProvisioning } : {}) }, reviewed)
            && (mutation.enabled ? sameStrictJsonValue(intent.steps, prepared.setupPlan.steps)
              : prepared.setupPlan.steps.every(step => intent.steps.some(candidate => sameStrictJsonValue(candidate, step))));
        };
        const emitProgress: NonNullable<AgentIsolationEffectDependencies['elevation']['emit']> = event => {
          effects.elevation.emit?.(event);
          context?.localActionContext?.operationProgress?.update({
            phase: event.type, label: 'Applying reviewed Agent isolation changes' });
        };
        const notApplied = (effect: Exclude<MachineElevatedResultV1, { outcome: 'applied' }>) => {
          if (effect.outcome === 'outcome_unknown') context?.localActionContext?.operationOwnerUpdate?.update({ state: 'running',
            outcome: { ok: false, errorCode: 'outcome_unknown', error: 'Elevated isolation effects could not be confirmed' } });
          return failed(effect.outcome === 'outcome_unknown' ? 'outcome_unknown'
            : effect.outcome === 'not_applied' && effect.reasonCode === 'cancelled' ? 'cancelled' : 'denied', operationId, effect.outcome === 'not_applied' ? effect : undefined);
        };
        let checkedPlan: PreparedAgentIsolationEffects['setupPlan'] | undefined;
        const applyAttended = async (prepared: PreparedAgentIsolationEffects): Promise<MachineElevatedResultV1> => {
          let effect: MachineElevatedResultV1 | undefined;
          const ownerUpdate = context!.localActionContext?.operationOwnerUpdate;
          ownerUpdate?.update({ cancellation: 'supported' });
          const task = await startAttendedMachineTask({ taskKind: 'machine.setup.apply.v1',
            homeId: homeServerIdentityId ?? target!.serverId, admission: context!.machineAdmission!, operationId,
            ownerUpdate, verifyCurrent: verify,
            run: async (taskContext, attendance) => {
              effect = await runElevatedMachineSetupIntent({ machineId: mutation.machineId, operationId,
                signal: taskContext.signal ? AbortSignal.any([context!.signal, taskContext.signal]) : context!.signal,
                basis: prepared.setupPlan.basis, steps: prepared.setupPlan.steps,
                acceptPlan: async plan => { checkedPlan = plan; onEffectAdmitted?.(); return true; },
              }, { ...effects.elevation, ...attendance,
                verifyCurrent: async () => await verify() && await matchesReviewedEffect(prepared, previous.policy),
                emit: event => { taskContext.emit(event); emitProgress(event); } });
              return { operationId };
            } });
          await waitForAttendedMachineTask(task, context!.signal);
          ownerUpdate?.update({ cancellation: 'unsupported' });
          return effect ?? (context!.signal.aborted ? { outcome: 'not_applied', reasonCode: 'cancelled' } : { outcome: 'outcome_unknown' });
        };
        // An administrator who must answer decides first: until the password is accepted and the setup is done,
        // the stored policy and the published status stay, so Agents keep starting as before.
        let attended: PreparedAgentIsolationEffects | undefined;
        const refuseAttended = async (basis: PreparedAgentIsolationEffects): Promise<MachineAgentIsolationSetResultV1 | undefined> => {
          if (!basis.attended || !basis.preview.plan.requiresAdmin) return undefined;
          const effect = await applyAttended(basis);
          if (effect.outcome === 'applied') { attended = basis; return undefined; }
          if (effect.outcome !== 'not_applied' || effect.reasonCode !== 'plan_stale') return notApplied(effect);
          const fresh = await prepareResult().catch(() => null);
          return fresh && 'preview' in fresh ? await requireReview(fresh) : failed('unavailable', operationId, fresh?.setup);
        };
        let refusal: MachineAgentIsolationSetResultV1 | undefined;
        let preparedForWrite: PreparedAgentIsolationEffects | undefined;
        let changed: PreparedAgentIsolationEffects | undefined;
        let preservedCreationVersion: number | undefined;
        const result = await mutateMachineMetadataFieldV1({ expectedMetadataVersion: mutation.expectedMetadataVersion,
          expectedPolicy: mutation.expectedPolicy, policy: desiredPolicy, comparison: 'field' }, {
          read: port.read,
          compareAndSwap: async input => {
            if (!await verify()) return { status: 'unavailable' };
            if (creationDefault) {
              const snapshot = await port.read();
              if (snapshot.status !== 'ready') return { status: snapshot.status };
              const currentPolicy = readMachineAgentIsolationPolicyV1(snapshot.metadata);
              if (currentPolicy.status !== 'ready') return { status: currentPolicy.status };
              if (currentPolicy.source === 'stored') {
                preservedCreationVersion = snapshot.metadataVersion;
                return { status: 'unavailable' };
              }
            }
            const current = attended ?? await prepareReviewedBasis();
            if (!current || !('preview' in current)) {
              if (current?.setup) refusal = failed('unavailable', operationId, current.setup);
              return { status: 'unavailable' };
            }
            if (!attended) {
              if (needsReview(current)) { changed = current; return { status: 'unavailable' }; }
              refusal = await refuseAttended(current);
              if (refusal) return { status: 'unavailable' };
            }
            // Attended setup must still match the reviewed native effects before publishing policy.
            if (attended && !await matchesReviewedEffect(attended, previous.policy)) {
              const fresh = await prepareResult().catch(() => null);
              if (fresh && 'preview' in fresh) changed = fresh;
              else if (fresh?.setup) refusal = failed('unavailable', operationId, fresh.setup);
              return { status: 'unavailable' };
            }
            if (!await verify()) return { status: 'unavailable' };
            preparedForWrite = current;
            const answer = await port.compareAndSwap(input);
            if (answer.status === 'conflict') preparedForWrite = attended;
            return answer;
          },
        }, agentIsolationMetadataFieldV1, { signal: context?.signal });
        if (preservedCreationVersion !== undefined) return MachineAgentIsolationSetResultV1Schema.parse({ kind: 'unchanged',
          metadataVersion: preservedCreationVersion, status: await qualifyMemberStatus(options.read().status, options.read()) });
        if (refusal) return refusal;
        if (changed) return await requireReview(changed);
        if (result.status === 'conflict') return MachineAgentIsolationSetResultV1Schema.parse({ kind: 'conflict', policy: result.policy, metadataVersion: result.metadataVersion });
        if (result.status !== 'applied' && result.status !== 'satisfied' && result.status !== 'unchanged') {
          return failed(result.status === 'outcomeUnknown' ? 'outcome_unknown' : result.status);
        }
        // A converged policy can bypass CAS, including after a losing attempt.
        // Its native settlement still requires a review of the current basis.
        if (!preparedForWrite) {
          const basis = await prepareReviewedBasis();
          if (!basis || !('preview' in basis)) return failed('unavailable', basis?.setup ? operationId : undefined, basis?.setup);
          if (needsReview(basis)) return await requireReview(basis);
          refusal = await refuseAttended(basis);
          if (refusal) return refusal;
          preparedForWrite = basis;
        }
        const prepared = preparedForWrite;
        const verifyEffect = async () => await verify() && await matchesReviewedEffect(prepared, desiredPolicy);
        const publish = async (status: MachineAgentIsolationStatusV1) => {
          // The admitted apply owns its status through settlement. Cancellation
          // stops native work; it must still withdraw the applying publication.
          await effects.publishStatus(status);
          const label = status.kind === 'applying' ? ({ account: 'Preparing separate Agent user', sudoers: 'Configuring Agent launch',
            workspace: 'Preparing workspace access', runtime_replacement: 'Waiting for Agent runtime replacement' } as const)[status.phase]
            : status.kind === 'disabled' ? 'Agent isolation turned off' : status.kind === 'effective'
              ? 'Agent isolation ready' : 'Agent isolation unavailable';
          context?.localActionContext?.operationProgress?.update({ phase: status.kind === 'applying' ? status.phase : status.kind, label });
        };
        const parkForReview = async (stage: 'before_native_apply' | 'native_apply_refused' | 'post_apply_check' | 'after_native_readiness',
          current?: PreparedAgentIsolationEffects | null) => {
          await publish({ kind: 'applying', phase: 'workspace' });
          const checked = current ?? await prepareResult().catch(() => null);
          const fresh = checked && 'preview' in checked ? checked : null;
          logger.warnLocalFile('[agent-isolation] Apply requires review', { operationId, stage,
            ...(fresh ? { comparison: compareMachineSetupEffectPlansV1(prepared.setupPlan, fresh.setupPlan),
              pendingFields: fresh.setupPlan.nativeFacts.flatMap((fact, index) => fact.status === 'satisfied' ? []
                : [`nativeFacts[${index}].status`]) } : {}) });
          if (!checked || !('preview' in checked)) {
            await publish(checked ? projectMachineAgentIsolationUnavailableStatusV1(checked)
              : { kind: 'unavailable', code: 'provisioning_unavailable' });
            return failed('unavailable', operationId, checked?.setup);
          }
          return await requireReview(checked);
        };
        await assertCurrentAdmission();
        if (!await matchesReviewedEffect(prepared, desiredPolicy)) {
          return await parkForReview('before_native_apply');
        }
        const retirement = prepared.preview.plan.retirement ? { retirement: {
          removed: prepared.preview.plan.retirement.filter(effect => effect.action === 'remove').map(effect => effect.stepId),
          retained: prepared.preview.plan.retirement.filter(effect => effect.action === 'retain'),
        } } : {};
        const currentStatus = options.read().status;
        const waitingForReplacement = currentStatus.kind === 'applying' && currentStatus.phase === 'runtime_replacement'
          && (prepared.preview.plan.sessionsToReplace > 0 || mutation.enabled && !effects.nativeReadiness);
        const settled = prepared.preview.plan.sessionsToReplace === 0
          && (mutation.enabled ? currentStatus.kind === 'effective' : currentStatus.kind === 'disabled');
        if (result.status !== 'applied' && !prepared.preview.plan.requiresAdmin && (waitingForReplacement || settled)) {
          return MachineAgentIsolationSetResultV1Schema.parse({ kind: 'unchanged', metadataVersion: result.metadataVersion,
            status: await qualifyMemberStatus(currentStatus, desiredPolicy), ...retirement });
        }
        const applying = { kind: 'applying', phase: mutation.enabled ? 'account' : 'runtime_replacement' } as const;
        onEffectAdmitted?.();
        await publish(applying);
        if (prepared.preview.plan.requiresAdmin && !attended) {
          const effect = await runElevatedEffect({ machineId: mutation.machineId, operationId, signal: context?.signal,
            effect: { kind: 'setupOperation', plans: [{ plan: prepared.setupPlan }] } },
          { ...effects.elevation, verifyCurrent: verifyEffect, emit: emitProgress });
          if (effect.outcome !== 'applied') {
            if (effect.outcome === 'not_applied' && effect.reasonCode === 'plan_stale') return await parkForReview('native_apply_refused');
            await publish(projectMachineAgentIsolationUnavailableStatusV1({ kind: 'unavailable',
              status: { kind: 'unavailable', code: 'provisioning_unavailable' },
              ...(effect.outcome === 'not_applied' ? { setup: effect } : {}) }));
            return notApplied(effect);
          }
        }
        // Setup is not effectiveness. Only the current daemon's finite native
        // qualification may publish it; existing Sessions must first be replaced.
        let status: MachineAgentIsolationStatusV1 = !mutation.enabled && effects.readSessionsToReplace() === 0
          ? { kind: 'disabled' } : { kind: 'applying', phase: 'runtime_replacement' };
        let workspacePath: string | undefined;
        if (mutation.enabled && effects.readSessionsToReplace() === 0) {
          // One finite CHECK after APPLY. Pending facts have no advancing event:
          // settle them with their native cause and the existing reviewed repair.
          const observed = await prepareResult(undefined, checkedPlan).catch(() => null);
          status = { kind: 'unavailable', code: 'provisioning_unavailable', prerequisite: {
            reason: 'native_effect_pending', requiredFact: 'native_readiness', detail: 'native_readiness_unavailable',
            remedy: 'machines.agentIsolation.preview',
          } };
          if (observed && 'preview' in observed) {
            const ready = observed;
            if (ready.preview.plan.requiresAdmin && ready.preview.plan.planDigest !== prepared.preview.plan.planDigest)
              return await parkForReview('post_apply_check', ready);
            const pendingStatus = ready.pendingStatus;
            if (pendingStatus) {
              status = pendingStatus;
              logger.warnLocalFile('[agent-isolation] Applied setup is not ready', { operationId, stage: 'post_apply_check',
                comparison: compareMachineSetupEffectPlansV1(prepared.setupPlan, ready.setupPlan),
                pendingFields: ready.setupPlan.nativeFacts.flatMap((fact, index) => fact.status === 'satisfied' ? []
                  : [`nativeFacts[${index}].status`]) });
            } else if (effects.nativeReadiness) {
              ({ status, workspacePath } = await observeAgentIsolationNativeReadiness({ installedCli: resolveAgentIsolationSharedLaunchCli(effects),
                roots: ready.preview.plan.roots.map(root => root.path), signal: context?.signal,
                privateRoots: effects.nativeReadiness.privateRoots, system: effects.nativeReadiness.system }));
            }
            // Changed policy or Workspace census cannot inherit the completed native proof.
            if (!await verifyEffect()) return await parkForReview('after_native_readiness');
            if (effects.readSessionsToReplace() !== 0) {
              status = { kind: 'applying', phase: 'runtime_replacement' };
              workspacePath = undefined;
            }
          } else if (observed) status = projectMachineAgentIsolationUnavailableStatusV1(observed);
        }
        await publish(status);
        return MachineAgentIsolationSetResultV1Schema.parse({ kind: 'accepted', operationId, metadataVersion: result.metadataVersion,
          status: await qualifyMemberStatus(status, desiredPolicy), ...(workspacePath ? { workspacePath } : {}), ...retirement });
      };
      try {
        // Agent isolation and Machine Setup can both change the host's native setup.
        // Acquire the shared slot before publishing the desired policy.
        return await machineNativeEffectAdmission.run({
          operation: { operationId, kind: 'agentIsolation', signal: context?.signal },
          keys: [{ kind: 'machineSetup' }],
        }, applyReviewedPolicy);
      } catch (error) {
        if (error instanceof MachineNativeEffectAdmissionError) {
          if (error.code === 'effect_in_progress') {
            // Preserve a stale review response when contention refuses the slot.
            const review = await reviewBeforeRefusal();
            if (review) return review;
          }
          throw new RpcError(error.message, error.code);
        }
        throw error;
      }
    };
    rpc.registerHandler(actionId, async (raw, ingress) => {
      if (actionId !== 'machines.agentIsolation.set' || !options.runActionOperation || !ingress) return await run(raw, ingress);
      const request = MACHINE_AGENT_ISOLATION_ACTION_INPUT_SCHEMAS[actionId].parse(raw);
      const context = buildActionExecutorContextForRpc({ ...ingress, actionId, serverId: request.serverId,
        localActionContext: { ...ingress.localActionContext,
          actionRequestId: ingress.localActionContext?.actionRequestId ?? ingress.operationPresentationRequestId ?? ingress.transportRequestId } });
      // Closing or reloading the App ends a change that still waits for the person. Once its
      // administrator work starts, only the operation's own Stop does: half a setup helps nobody.
      const caller = new AbortController();
      const leave = () => caller.abort(ingress.signal.reason);
      ingress.signal.addEventListener('abort', leave, { once: true });
      if (ingress.signal.aborted) leave();
      let admitted = false;
      const outliveCaller = () => { admitted = true; ingress.signal.removeEventListener('abort', leave); };
      const verifyCaller = ingress.verifyMachineAdmissionCurrent;
      const result = await options.runActionOperation({ actionId, input: request, context,
        execute: async operation => ({ ok: true, result: await run(raw, { ...ingress,
          signal: operation.signal ? AbortSignal.any([caller.signal, operation.signal]) : caller.signal,
          ...(verifyCaller ? { verifyMachineAdmissionCurrent: async () => admitted || await verifyCaller() } : {}),
          localActionContext: { ...ingress.localActionContext, ...operation } }, outliveCaller) }),
      }).finally(outliveCaller);
      if (!result.ok) throw new RpcError(result.error, result.errorCode);
      return MachineAgentIsolationSetResultV1Schema.parse(result.result);
    });
  }
}
