import { isActionFamilyId } from '../actionFamilies.js';
import { MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_GET_ACTION_ID_V1 } from '../../../machines/managed/actionIdsV1.js';
import { isManagedInventoryDeleteInputV1, ManagedInventoryDeleteOutputV1Schema, ManagedDeleteOutputV1Schema, ManagedGetOutputV1Schema, ManagedMachineActionIdV1Schema, ManagedMachineActionInputSchemasV1, ManagedMachineActionOutputSchemasV1 } from '../../../machines/managed/actionsV1.js';
import { readActionFailureEnvelope } from '../actionFailureEnvelope.js';
import { MachineReferenceCensusV1Schema, type MachineReferenceCensusV1 } from '../../../machines/machineReferenceCensusV1.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { normalizeId } from '../inputReading.js';
import { ManagedBootstrapFailureDetailsV1Schema, ManagedControllerRequestFailureDetailsV1Schema, ManagedNativeFailureDetailsV1Schema } from '../../operations/v1.js';
import { normalizeActionExecutorThrownError } from '../resultProjection.js';
import { ManagedRefusalCodeV1Schema } from '../../../machines/managed/providerFactsV1.js';
import { MACHINE_PRESET_ARCHIVE_ACTION_ID_V1 } from '../../../machines/managed/machinePresetActionIdsV1.js';
import { MACHINE_PRESET_PREPARE_ACTION_ID_V1, MachinePresetHttpActionIdV1Schema, type MachinePresetActionInputSchemasV1, type MachinePresetActionInputV1 } from '../../../machines/managed/machinePresetActionsV1.js';
import type { ActionApprovedOperationAdmissionV1, ActionExecuteResult, ActionExecutorContext } from '../types.js';
import { ManagedMachinePresetGetResultV1Schema, ManagedMachinePresetListResultV1Schema } from '../../../machines/managed/managedMachinePresetV1.js';
import type { CoreInvocation, DispatchFacts, PreparedCoreAdmission } from '../coreInvocation.js';
import type { ActionExecutorDeps } from '../types.js';
import type { z } from '../../../zodRuntimePolicy.js';
import type { ItemShareKindV1 } from '../../../teams/itemShareRecordV1.js';
import { executeItemShareActionV1, executeMachinePresetArchiveShareV1, type ItemShareRecordHost } from '../itemShares.js';



export async function dispatchMachineManaged(inv: Pick<CoreInvocation, 'actionId' | 'deps' | 'admittedInput' | 'ctx'> & Readonly<{
  openRecord: (itemKind: ItemShareKindV1) => Promise<ItemShareRecordHost>;
  isDeferredApprovalResult: (result: ActionExecuteResult) => boolean;
  workflowApprovedOperation?: ActionApprovedOperationAdmissionV1 | null;
  machineSetupPlacement?: PreparedCoreAdmission['machineSetupPlacement'];
  retireOpenManagedDeleteApprovals: (input: Readonly<{ homeId: string; managedId: string }>, ctx: ActionExecutorContext) => Promise<void>;
}>): Promise<ActionExecuteResult | null> {
  const { actionId, deps, admittedInput, ctx, isDeferredApprovalResult, workflowApprovedOperation, retireOpenManagedDeleteApprovals } = inv;

      const managedMachineActionId = isActionFamilyId(actionId, ManagedMachineActionIdV1Schema) ? actionId : null;
      if (managedMachineActionId !== null) {
        if (managedMachineActionId === 'machines.setup.plan') {
          if (!deps.machineSetupPlan) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const result = await deps.machineSetupPlan({ input: admittedInput as z.infer<(typeof ManagedMachineActionInputSchemasV1)['machines.setup.plan']>,
            context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) });
          return readActionFailureEnvelope(result) ?? { ok: true, result: ManagedMachineActionOutputSchemasV1['machines.setup.plan'].parse(result) };
        }
        if (managedMachineActionId === 'machines.setup.apply') {
          if (!deps.machineSetupApply) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const result = await deps.machineSetupApply({ input: admittedInput as z.infer<(typeof ManagedMachineActionInputSchemasV1)['machines.setup.apply']>,
            context: ctx, ...(inv.machineSetupPlacement ? { placement: inv.machineSetupPlacement } : {}),
            ...(workflowApprovedOperation ? { approvedOperation: workflowApprovedOperation } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}) });
          return readActionFailureEnvelope(result) ?? { ok: true, result };
        }
        if (managedMachineActionId === MACHINE_SETUP_UPDATES_ROLLOUT_ACTION_ID_V1) {
          if (!deps.machineSetupUpdatesRollout) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const result = await deps.machineSetupUpdatesRollout({
            input: admittedInput as z.infer<(typeof ManagedMachineActionInputSchemasV1)['machines.setup.updates.rollout']>,
            context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return readActionFailureEnvelope(result) ?? { ok: true, result };
        }
        if (managedMachineActionId === 'machines.setup.updates.apply') {
          if (!deps.machineSetupUpdatesApply) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const result = await deps.machineSetupUpdatesApply({
            input: admittedInput as z.infer<(typeof ManagedMachineActionInputSchemasV1)['machines.setup.updates.apply']>,
            context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return readActionFailureEnvelope(result) ?? { ok: true, result };
        }
        if (managedMachineActionId === 'machines.setup.remove') {
          if (!deps.machineSetupRemove) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const result = await deps.machineSetupRemove({
            input: admittedInput as z.infer<(typeof ManagedMachineActionInputSchemasV1)['machines.setup.remove']>,
            context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return readActionFailureEnvelope(result) ?? { ok: true, result };
        }
        if (managedMachineActionId === 'machines.managed.references.get') {
          const input = admittedInput as z.infer<(typeof ManagedMachineActionInputSchemasV1)['machines.managed.references.get']>;
          const result = MachineReferenceCensusV1Schema.parse(deps.managedMachineReferences
            ? await deps.managedMachineReferences({ input, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) })
            : { homeId: input.homeId, machineId: null, coverage: 'partial', references: [], unavailable: ['requester_authority'] });
          return { ok: true, result };
        }
        if (managedMachineActionId === MANAGED_DELETE_ACTION_ID_V1 && isManagedInventoryDeleteInputV1(admittedInput)) {
          if (!deps.managedInventoryDelete) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          try {
            const result = await deps.managedInventoryDelete({ input: admittedInput, context: ctx, signal: ctx.signal });
            return readActionFailureEnvelope(result) ?? { ok: true, result: ManagedInventoryDeleteOutputV1Schema.parse(result) };
          } catch (error) {
            return { ok: false, ...normalizeActionExecutorThrownError(error, managedMachineActionId) };
          }
        }
        if (!deps.managedMachineAction) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        try {
          // Acquire can stamp an Agent start after core schema admission.
          const nativeInput = managedMachineActionId === 'machines.managed.acquire'
            ? ManagedMachineActionInputSchemasV1[managedMachineActionId].parse(admittedInput)
            : admittedInput as z.infer<(typeof ManagedMachineActionInputSchemasV1)[typeof managedMachineActionId]>;
          let machineReferences: MachineReferenceCensusV1 | undefined;
          let nativeContext = ctx;
          if (managedMachineActionId === 'machines.managed.delete') {
            const deleteInput = nativeInput as z.infer<(typeof ManagedMachineActionInputSchemasV1)['machines.managed.delete']>;
            const reviewedMachineReferences = ctx.reviewedMachineReferences?.homeId === deleteInput.homeId
              ? MachineReferenceCensusV1Schema.parse(ctx.reviewedMachineReferences)
              : undefined;
            machineReferences = reviewedMachineReferences ?? MachineReferenceCensusV1Schema.parse(deps.managedMachineReferences
              ? await deps.managedMachineReferences({ input: deleteInput, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) })
              : { homeId: deleteInput.homeId, machineId: null, coverage: 'partial', references: [], unavailable: ['requester_authority'] });
            const census = machineReferences;
            const acceptance = ctx.operationAcceptance;
            if (acceptance) nativeContext = { ...ctx, operationAcceptance: { ...acceptance,
              accept: receipt => acceptance.accept(ManagedDeleteOutputV1Schema.parse({ ...readRecord(receipt), machineReferences: census })),
            } };
          }
          const result = await deps.managedMachineAction({
            actionId: managedMachineActionId,
            input: nativeInput,
            context: nativeContext,
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          const failure = readActionFailureEnvelope(result);
          if (failure) return failure;
          if (managedMachineActionId === MANAGED_GET_ACTION_ID_V1 && deps.machinePresetOpen) {
            const read = ManagedGetOutputV1Schema.safeParse(result);
            if (read.success && 'presetContent' in read.data && read.data.machine.preset.contentEncryptionMode === 'e2ee') {
              const [opened] = await deps.machinePresetOpen({
                presets: [read.data], context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}),
              });
              if (opened) return { ok: true, result: { ...read.data, opened } };
            }
          }
          const projectedResult = machineReferences ? { ...readRecord(result), machineReferences } : result;
          if (managedMachineActionId === 'machines.managed.delete') {
            const deferred = { ok: true as const, result: projectedResult };
            if (isDeferredApprovalResult(deferred)) return deferred;
            const deleteResult = ManagedDeleteOutputV1Schema.parse(projectedResult);
            if (deleteResult.kind === 'accepted') {
              const deleteInput = nativeInput as z.infer<(typeof ManagedMachineActionInputSchemasV1)['machines.managed.delete']>;
              try {
                await retireOpenManagedDeleteApprovals(deleteInput, ctx);
              } catch (error) {
                try {
                  await deps.recordApprovalRetirementWarning?.({
                    code: normalizeId(readRecord(error).code) || 'retirement_failed',
                  });
                } catch {
                  // Retirement and its diagnostics are both post-effect best effort.
                }
              }
            }
            return { ok: true, result: deleteResult };
          }
          return { ok: true, result: projectedResult };
        } catch (error) {
          if (readRecord(error).code === 'action_outcome_unknown') {
            // The managed effect owner could not confirm a dispatched effect.
            // Preserve that existing Action outcome across thrown host errors.
            return { ok: false, ...normalizeActionExecutorThrownError(error, managedMachineActionId),
              errorCode: 'action_outcome_unknown' };
          }
          if (ManagedControllerRequestFailureDetailsV1Schema.safeParse(readRecord(error).details).success
            || ManagedNativeFailureDetailsV1Schema.safeParse(readRecord(error).details).success
            || ManagedBootstrapFailureDetailsV1Schema.safeParse(readRecord(error).details).success) {
            return { ok: false, ...normalizeActionExecutorThrownError(error, managedMachineActionId) };
          }
          const refusal = ManagedRefusalCodeV1Schema.safeParse(readRecord(error).code);
          if (refusal.success) return { ok: false, ...normalizeActionExecutorThrownError(error, managedMachineActionId), errorCode: refusal.data };
          return { ok: false, ...normalizeActionExecutorThrownError(error, managedMachineActionId) };
        }
      }

      const machinePresetActionId = isActionFamilyId(actionId, MachinePresetHttpActionIdV1Schema) ? actionId : null;
      if (actionId === MACHINE_PRESET_PREPARE_ACTION_ID_V1) {
        if (!deps.machinePresetPrepare) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await deps.machinePresetPrepare({
          input: admittedInput as z.infer<(typeof MachinePresetActionInputSchemasV1)[typeof MACHINE_PRESET_PREPARE_ACTION_ID_V1]>,
          context: ctx,
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return readActionFailureEnvelope(result) ?? { ok: true, result };
      }
      if (machinePresetActionId !== null) {
        const transport = deps.machinePresetAction;
        const options = { context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) };
        if (machinePresetActionId === MACHINE_PRESET_ARCHIVE_ACTION_ID_V1) {
          const input = admittedInput as MachinePresetActionInputV1<typeof MACHINE_PRESET_ARCHIVE_ACTION_ID_V1>;
          const archive = deps.machinePresetArchive;
          const withShareWithdrawal: Parameters<NonNullable<typeof archive>>[0]['withShareWithdrawal'] =
            (preset, run) => executeMachinePresetArchiveShareV1(preset, inv.openRecord, run);
          if (archive) {
            const result = await archive({ input, ...options, withShareWithdrawal });
            return readActionFailureEnvelope(result) ?? { ok: true, result };
          }
          if (transport) {
            const raw = await transport({ actionId: 'machines.presets.get', input: { homeId: input.homeId, id: input.id }, ...options });
            const failure = readActionFailureEnvelope(raw);
            if (failure) return failure;
            const read = ManagedMachinePresetGetResultV1Schema.parse(raw);
            if (read.kind === 'refused') return { ok: true, result: read };
            if (read.preset.revision !== input.expectedRevision) {
              return { ok: true, result: { kind: 'conflict', currentRevision: read.preset.revision } };
            }
            const result = await withShareWithdrawal(read.preset, () => transport({ actionId: machinePresetActionId, input, ...options }));
            return readActionFailureEnvelope(result) ?? { ok: true, result };
          }
        }
        if (!transport) {
          return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
        }
        const result = await executeItemShareActionV1({
          actionId: machinePresetActionId,
          input: admittedInput,
          openRecord: inv.openRecord,
          callHome: () => transport({
            actionId: machinePresetActionId,
            input: admittedInput as z.infer<(typeof MachinePresetActionInputSchemasV1)[typeof machinePresetActionId]>,
            ...options,
          }),
          openPresetForShare: async (preset, expectedTeamId) => {
            const [opened] = await deps.machinePresetOpen?.({ presets: [preset], expectedTeamId, ...options }) ?? [];
            return opened?.kind === 'opened' && opened.presetId === preset.id;
          },
        });
        return readActionFailureEnvelope(result)
          ?? { ok: true, result: await openMachinePresetRead(machinePresetActionId, result, deps, ctx) };
      }
  return null;
}

/** Attach the host's opening of the requester's E2EE presets to the server's sealed rows. */
async function openMachinePresetRead(actionId: string, result: unknown, deps: ActionExecutorDeps,
  ctx: ActionExecutorContext): Promise<unknown> {
  if (!deps.machinePresetOpen) return result;
  const open = (presets: Parameters<NonNullable<ActionExecutorDeps['machinePresetOpen']>>[0]['presets']) =>
    deps.machinePresetOpen!({ presets, context: ctx, ...(ctx.signal ? { signal: ctx.signal } : {}) });
  if (actionId === 'machines.presets.get') {
    const read = ManagedMachinePresetGetResultV1Schema.safeParse(result);
    if (!read.success || read.data.kind !== 'found' || read.data.preset.contentEncryptionMode !== 'e2ee') return result;
    const [opened] = await open([read.data.preset]);
    return opened ? { ...read.data, opened } : read.data;
  }
  if (actionId === 'machines.presets.list') {
    const read = ManagedMachinePresetListResultV1Schema.safeParse(result);
    if (!read.success || read.data.kind !== 'listed') return result;
    const sealed = read.data.presets.filter(preset => preset.contentEncryptionMode === 'e2ee');
    const opened = sealed.length === 0 ? [] : await open(sealed);
    return opened.length === 0 ? read.data : { ...read.data, opened };
  }
  return result;
}
