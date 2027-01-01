import { resolveWorkspaceWritesV1 } from '../../../prompts/roles/roleWorkspaceWritesV1.js';
import { readExecutionRunMissingMethodRefusal } from '../../../execution/runs/protocolSupport.js';
import { createExecutionRunMessageInputId, DEFAULT_EXECUTION_RUN_SEND_DELIVERY } from '../../../execution/runs/runPrimitives.js';
import { resolveDetachedRunTargetMachineId, resolveExecutionRunScope, withoutExecutionRunScope, resolveServerIdForExecutionRunScope } from '../sessionScope.js';
import { resolveWaitingExecutionRunLaunchOrigin, separateHostLaunchOrigin, buildExecutionRunCallOptions, checkDetachedExecutionRunProtocolV2, readFanoutStartError, readCompleteExecutionRunStartIdentity, hasExecutionRunStartIdentityEvidence, classifyExecutionRunStartFailure, parseExecutionRunWaitResult, isExecutionRunWaitCancellation, refuseExecutionRunStartOutsideCallerGrantV1 } from '../executionRuns.js';
import { resolveRunStartModelAndConfig } from '../agentStartAdmission.js';
import { createPermissionPolicyResult, resolveAgentExecutionRunPermission, bindAgentExistingExecutionRunAuthority } from '../callerContext.js';
import { EXECUTION_RUN_ACTION_PERMISSION_MODES } from '../../executionRunActionPermissionMode.js';
import { normalizeActionExecutorThrownError, completeActionResult, completeExecutionRunServiceActionResult } from '../resultProjection.js';
import { readFailureEnvelopeDetails } from '../actionFailureEnvelope.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { ExecutionRunGetResponseAnswerSchema, readExecutionRunStartRunCreation, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema, ExecutionRunGetResponseSchema, withExecutionRunStartFailureDetails } from '../../../execution/runs/responseSchemas.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import type { AdmittedActionInputById } from '../../actionSpecs.js';
import type { ExecutionRunCallOptions } from '../executionRuns.js';
import { normalizeId } from '../inputReading.js';
import { ExecutionRunCancelTurnRequestSchema } from '../../../execution/runs/cancelTurn.js';
import { ExecutionRunWaitConditionSchema } from '../../../execution/runs/waitForTerminal.js';
import type { DispatchFacts } from '../coreInvocation.js';
import type { CoreInvocation, PreparedCoreAdmission } from '../coreInvocation.js';
import type { ActionId } from '../../actionIds.js';
import { readOfferedPermissionFollowUp, completeOfferedPermissionChoice } from '../session/controls.js';
import { projectActionFailureCauseV1 } from '../../actionExecutionResult.js';
import { RPC_ERROR_CODES } from '../../../rpc/errors.js';



export async function dispatchRunsDispatch1(inv: Pick<CoreInvocation, 'actionId' | 'parsed' | 'ctx' | 'deps' | 'data'> & Readonly<{
  dispatchFacts: DispatchFacts;
  startExecutionRunWithSelection: (sessionId: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[0], input: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[1], opts: Parameters<NonNullable<ActionExecutorDeps['executionRunStart']>>[2], context: ActionExecutorContext) => ReturnType<NonNullable<ActionExecutorDeps['executionRunStart']>>;
  executeFollowUp: (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
}>): Promise<ActionExecuteResult | null> {
  const { actionId, parsed, ctx, deps, data, dispatchFacts, startExecutionRunWithSelection } = inv;

        if (actionId === 'execution.run.start') {
          const waitForCompletion = data.waitForCompletion === true ? deps.executionRunWait : undefined;
          if (data.waitForCompletion === true && !waitForCompletion) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : ctx.executionRunTargetMachineId,
            sessionId === null ? ctx.executionRunPermissionRequestStore : undefined,
            sessionId === null ? ctx.executionRunWorkflowObservationSink : undefined,
            ctx,
          );
          const exactInputResults = data.localInputId !== undefined || data.resultContract !== undefined;
          const runScopedAgentBindings = data.roleId !== undefined || data.launchProfileId !== undefined
            || data.teamCredentialModel !== undefined || (
            data.intent === 'agent' && (
              data.cwd !== undefined
              || data.capabilitySelection !== undefined
              || data.modelId !== undefined
              || data.modelSelection !== undefined
              || data.sessionConfigOptionOverrides !== undefined
              || data.connectedServices !== undefined
              || (Array.isArray(data.connectedServicesDefaultServiceIds) && data.connectedServicesDefaultServiceIds.length > 0)
            )
          );
          const secretReferenceOverlay = data.secretReferenceOverlay !== undefined;
          const needsProtocolV2 = sessionId === null
            || data.waitForCompletion === true
            || data.waitTimeoutSeconds !== undefined
            || exactInputResults
            || runScopedAgentBindings
            || secretReferenceOverlay;
          let dispatchOpts = opts;
          if (needsProtocolV2) {
            const capability = await checkDetachedExecutionRunProtocolV2(
              deps,
              sessionId,
              opts,
              {
                startAndWait: data.waitForCompletion === true || data.waitTimeoutSeconds !== undefined,
                exactInputResults,
                runScopedAgentBindings,
                secretReferenceOverlay,
              },
            );
            if (!capability.ok) {
              return classifyExecutionRunStartFailure(capability, 'noRunCreated');
            }
            dispatchOpts = capability.opts;
          }

          const runOptions = resolveRunStartModelAndConfig(data);
          if (!runOptions.ok) {
            return classifyExecutionRunStartFailure(
              runOptions.error,
              'noRunCreated',
            );
          }
          const request: Record<string, unknown> = { ...data };
          delete request.sessionId;
          delete request.waitForCompletion;
          delete request.waitTimeoutSeconds;
          // The `configOptions` shorthand is merged into the canonical `sessionConfigOptionOverrides`
          // above; never forward it as a second vocabulary on the run request.
          delete request.configOptions;
          request.launchOrigin = resolveWaitingExecutionRunLaunchOrigin(ctx, sessionId);
          if (runOptions.options.modelId) {
            request.modelId = runOptions.options.modelId;
          } else {
            delete request.modelId;
          }
          if (runOptions.options.sessionConfigOptionOverrides) {
            request.sessionConfigOptionOverrides = runOptions.options.sessionConfigOptionOverrides;
          } else {
            delete request.sessionConfigOptionOverrides;
          }
          const executionRunPermission = resolveAgentExecutionRunPermission(
            ctx,
            request.permissionMode,
            EXECUTION_RUN_ACTION_PERMISSION_MODES,
          );
          if (!executionRunPermission.ok) {
            return classifyExecutionRunStartFailure(executionRunPermission.error, 'noRunCreated');
          }
          const permissionDecision = executionRunPermission.permissionDecision;
          if (permissionDecision?.ok === false) {
            return classifyExecutionRunStartFailure(
              createPermissionPolicyResult(ctx, permissionDecision),
              'noRunCreated',
            );
          }
          if (permissionDecision?.ok === true) {
            request.permissionMode = permissionDecision.requestedMode;
          }
          if (executionRunPermission.causalPermissionAuthority) {
            dispatchOpts = {
              ...(dispatchOpts ?? {}),
              causalPermissionAuthority: executionRunPermission.causalPermissionAuthority,
            };
          }
          let rawStartResult: unknown;
          if (ctx.agentStartWorkDepth !== undefined) dispatchOpts = { ...dispatchOpts, workDepth: ctx.agentStartWorkDepth, agentStartContext: ctx.agentStartContext, workspaceWrites: resolveWorkspaceWritesV1(dispatchOpts?.workspaceWrites, ctx.agentStartWorkspaceWrites), sessionAgentSpawnPolicyV1: ctx.sessionAgentSpawnPolicyV1 };
          let startResult: ActionExecuteResult;
          try {
            dispatchFacts.executionRunStartDispatched = true;
            rawStartResult = await startExecutionRunWithSelection(sessionId, request, dispatchOpts, ctx);
            const returnedIdentity = readCompleteExecutionRunStartIdentity(rawStartResult);
            startResult = returnedIdentity
              ? { ok: true, result: returnedIdentity }
              : completeExecutionRunServiceActionResult(actionId, rawStartResult);
          } catch (error) {
            const failure = normalizeActionExecutorThrownError(error, 'execution.run.start');
            const details = readFailureEnvelopeDetails(readRecord(error));
            return classifyExecutionRunStartFailure(
              { ok: false, ...failure, ...(details !== undefined ? { details } : {}) },
              readExecutionRunStartRunCreation(details),
              error,
            );
          }
          if (!startResult.ok) {
            return classifyExecutionRunStartFailure(
              startResult,
              hasExecutionRunStartIdentityEvidence(rawStartResult)
                ? 'outcomeUnknown'
                : readExecutionRunStartRunCreation(startResult.details),
            );
          }
          const res = startResult.result;
          const serviceFailure = readRecord(res);
          if (serviceFailure.ok === false) {
            const projectedFailure = completeExecutionRunServiceActionResult(actionId, res);
            if (!projectedFailure.ok) return classifyExecutionRunStartFailure(projectedFailure,
              hasExecutionRunStartIdentityEvidence(rawStartResult)
                ? 'outcomeUnknown' : readExecutionRunStartRunCreation(projectedFailure.details));
            const failure = readFanoutStartError(res);
            const details = readFailureEnvelopeDetails(serviceFailure);
            return {
              ok: false,
              errorCode: failure.errorCode ?? 'execution_run_failed',
              error: failure.error,
              details: withExecutionRunStartFailureDetails(
                details,
                hasExecutionRunStartIdentityEvidence(rawStartResult)
                  ? 'outcomeUnknown'
                  : readExecutionRunStartRunCreation(details),
              ),
            };
          }
          const parsedStartResponse = ExecutionRunStartResponseSchema.safeParse(res);
          if (!parsedStartResponse.success) {
            return classifyExecutionRunStartFailure(
              {
                ok: false,
                errorCode: 'execution_run_failed',
                error: 'execution_run_invalid_response',
              },
              'outcomeUnknown',
            );
          }
          const admittedStartResult: ActionExecuteResult = {
            ok: true,
            result: parsedStartResponse.data,
          };
          ctx.onExecutionRunStarted?.(parsedStartResponse.data.runId);
          if (!waitForCompletion) return admittedStartResult;

          const receipt = ctx.executionRunWorkflowRunId ? {
            ...parsedStartResponse.data,
            sessionId,
            ...(dispatchOpts?.exactMachineId ? { machineId: dispatchOpts.exactMachineId } : {}),
          } : parsedStartResponse.data;
          const runId = receipt.runId;
          // The waiter is a client concern: compose the existing scoped waiter
          // after a successful start without turning caller cancellation into a
          // run stop. A typed timeout remains nested under the accepted run.
          try {
            const rawWait = await waitForCompletion(sessionId, {
              runId,
              ...(typeof data.waitTimeoutSeconds === 'number'
                ? { timeoutSeconds: data.waitTimeoutSeconds }
                : {}),
            }, dispatchOpts);
            const wait = parseExecutionRunWaitResult(rawWait);
            if (!wait.success) {
              return {
                ok: true,
                result: ExecutionRunStartResponseSchema.parse({
                  ...receipt,
                  wait: { ok: false, code: 'execution_run_failed' },
                }),
              };
            }
            return {
              ok: true,
              result: ExecutionRunStartResponseSchema.parse({ ...receipt, wait: wait.data }),
            };
          } catch (error) {
            try {
              deps.recordActionOutputDiagnostic?.({ source: 'action.execution_run.start.wait', phase: 'action.execution_run.start.wait', issues: [],
                failureCause: projectActionFailureCauseV1(error, 'action.execution_run.start.wait', { allowUnknownErrorCode: false }) });
            } catch { /* Diagnostics cannot replace the accepted Run result. */ }
            return {
              ok: true,
              result: ExecutionRunStartResponseSchema.parse({
                ...receipt,
                wait: isExecutionRunWaitCancellation(error, ctx.signal)
                  ? { ok: false, code: 'cancelled' }
                  : { ok: false, code: 'execution_run_failed' },
              }),
            };
          }
        }

        if (actionId === 'execution.run.list') {
          if (!deps.executionRunList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          // The exact receiver admits passive reads and reports its own refusals.
          const res = await deps.executionRunList(sessionId, withoutExecutionRunScope(parsed.data), opts);
          return completeExecutionRunRead(actionId, sessionId, res);
        }

        if (actionId === 'execution.run.get') {
          if (!deps.executionRunGet) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            sessionId === null ? ctx.executionRunPermissionRequestStore : undefined,
            sessionId === null && data.waitForInputId ? ctx.executionRunWorkflowObservationSink : undefined,
            ctx,
          );
          const res = await deps.executionRunGet(sessionId, {
            runId: data.runId,
            includeStructured: data.includeStructured === true,
            ...(typeof data.includeLatestToolResult === 'boolean' ? { includeLatestToolResult: data.includeLatestToolResult } : {}),
            ...(data.transcript ? { transcript: data.transcript } : {}),
            ...(data.waitForInputId ? { waitForInputId: data.waitForInputId } : {}),
            ...(data.waitForOutput ? { waitForOutput: data.waitForOutput } : {}),
          }, opts);
          return completeExecutionRunRead(actionId, sessionId, res);
        }

        if (actionId === 'execution.run.send') {
          if (!deps.detachedExecutionRunSend) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const detachedInput = parsed.data as AdmittedActionInputById[typeof actionId];
          const sessionId = detachedInput.sessionId;
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            sessionId === null ? ctx.executionRunPermissionRequestStore : undefined,
            sessionId === null ? ctx.executionRunWorkflowObservationSink : undefined,
            ctx,
          );
          const authority = bindAgentExistingExecutionRunAuthority(ctx, opts);
          if (!authority.ok) return authority.error;
          const capability = await checkDetachedExecutionRunProtocolV2(deps, sessionId, authority.opts, {
            startAndWait: false,
            exactInputResults: detachedInput.localInputId !== undefined || detachedInput.resultContract !== undefined,
            secretReferenceOverlay: false,
          });
          if (!capability.ok) return capability;
          // Made before the request travels, so a repeat of it cannot start the work twice. A held or
          // observed turn belongs to its caller, who must name the input.
          const localInputId = detachedInput.localInputId ?? (detachedInput.resume === true
            && opts?.permissionRequestStore === undefined && opts?.workflowObservationSink === undefined
            ? createExecutionRunMessageInputId() : undefined);
          const res = await deps.detachedExecutionRunSend(sessionId, {
            runId: detachedInput.runId,
            message: detachedInput.message,
            delivery: detachedInput.delivery ?? DEFAULT_EXECUTION_RUN_SEND_DELIVERY,
            ...(detachedInput.resume === true ? { resume: true } : {}),
            ...(localInputId ? { localInputId } : {}),
            ...(detachedInput.resultContract ? { resultContract: detachedInput.resultContract } : {}),
            ...(detachedInput.structuredInput ? { structuredInput: detachedInput.structuredInput } : {}),
          }, capability.opts);
          return completeExecutionRunServiceActionResult(actionId, res);
        }

        if (actionId === 'execution.run.ensure') {
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          if (!deps.executionRunEnsure) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:execution.run.ensure' };
          }
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          const authority = bindAgentExistingExecutionRunAuthority(ctx, opts);
          if (!authority.ok) return authority.error;
          const capability = await checkDetachedExecutionRunProtocolV2(deps, sessionId, authority.opts, { startAndWait: false });
          if (!capability.ok) return capability;
          const res = await deps.executionRunEnsure(sessionId, {
            runId: data.runId,
            ...(data.resume === true ? { resume: true } : {}),
          }, capability.opts);
          return completeExecutionRunServiceActionResult(actionId, res);
        }

        if (actionId === 'execution.run.ensure_or_start') {
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          if (!deps.executionRunEnsureOrStart) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:execution.run.ensure_or_start' };
          }
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          const existingAuthority = data.runId
            ? bindAgentExistingExecutionRunAuthority(ctx, opts)
            : { ok: true as const, opts };
          if (!existingAuthority.ok) return existingAuthority.error;
          let start = data.start ? withoutExecutionRunScope(data.start) : undefined;
          let dispatchOpts = existingAuthority.opts;
          if (start) {
            const exactInputResults = start.localInputId !== undefined || start.resultContract !== undefined;
            const runScopedAgentBindings = start.roleId !== undefined || start.launchProfileId !== undefined
              || start.teamCredentialModel !== undefined || (start.intent === 'agent' && (
                start.cwd !== undefined || start.capabilitySelection !== undefined || start.modelId !== undefined
                || start.modelSelection !== undefined || start.sessionConfigOptionOverrides !== undefined
                || start.connectedServices !== undefined || (Array.isArray(start.connectedServicesDefaultServiceIds) && start.connectedServicesDefaultServiceIds.length > 0)));
            const secretReferenceOverlay = start.secretReferenceOverlay !== undefined;
            const capability = await checkDetachedExecutionRunProtocolV2(deps, sessionId, dispatchOpts, {
              startAndWait: false, exactInputResults, runScopedAgentBindings, secretReferenceOverlay,
            });
            if (!capability.ok) return capability;
            dispatchOpts = capability.opts;
            const { request, ...starter } = separateHostLaunchOrigin({ ...start,
              launchOrigin: resolveWaitingExecutionRunLaunchOrigin(ctx, sessionId) });
            start = request;
            dispatchOpts = { ...dispatchOpts, ...starter };
            const executionRunPermission = resolveAgentExecutionRunPermission(
              ctx,
              start.permissionMode,
              EXECUTION_RUN_ACTION_PERMISSION_MODES,
            );
            if (!executionRunPermission.ok) {
              return executionRunPermission.error;
            }
            const permissionDecision = executionRunPermission.permissionDecision;
            if (permissionDecision?.ok === false) {
              return createPermissionPolicyResult(ctx, permissionDecision);
            }
            if (permissionDecision?.ok === true) {
              start = { ...start, permissionMode: permissionDecision.requestedMode };
            }
            const notGranted = refuseExecutionRunStartOutsideCallerGrantV1(start, ctx);
            if (notGranted) return notGranted;
            if (executionRunPermission.causalPermissionAuthority) {
              dispatchOpts = {
                ...(dispatchOpts ?? {}),
                causalPermissionAuthority: executionRunPermission.causalPermissionAuthority,
              };
            }
            if (ctx.agentStartWorkDepth !== undefined) dispatchOpts = { ...dispatchOpts,
              workDepth: ctx.agentStartWorkDepth, agentStartContext: ctx.agentStartContext,
              workspaceWrites: resolveWorkspaceWritesV1(dispatchOpts?.workspaceWrites, ctx.agentStartWorkspaceWrites), sessionAgentSpawnPolicyV1: ctx.sessionAgentSpawnPolicyV1 };
          }
          const res = await deps.executionRunEnsureOrStart(sessionId, {
            ...(data.runId ? { runId: data.runId } : {}),
            ...(start ? { start } : {}),
            ...(data.resume === true ? { resume: true } : {}),
          }, dispatchOpts);
          return completeExecutionRunServiceActionResult(actionId, res);
        }

        if (actionId === 'execution.run.stream.start') {
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          if (!deps.executionRunStreamStart) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:execution.run.stream.start' };
          }
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          const authority = bindAgentExistingExecutionRunAuthority(ctx, opts);
          if (!authority.ok) return authority.error;
          const nestedActionOptions: ExecutionRunCallOptions = {
            ...(authority.opts ?? {}),
            ...(ctx.authority ? { authority: ctx.authority } : {}),
            ...(ctx.actionCaller ? { actionCaller: ctx.actionCaller } : {}),
            ...(normalizeId(ctx.runtimeAccountId) ? { runtimeAccountId: normalizeId(ctx.runtimeAccountId) } : {}),
            ...(normalizeId(ctx.actionRequestId) ? { actionRequestId: normalizeId(ctx.actionRequestId) } : {}),
            ...(ctx.externalActionCredential ? { externalActionCredential: ctx.externalActionCredential } : {}),
            ...(ctx.externalActionExecutionAuthorization ? { externalActionExecutionAuthorization: ctx.externalActionExecutionAuthorization } : {}),
            ...(ctx.signExternalActionApprovalInput ? { signExternalActionApprovalInput: ctx.signExternalActionApprovalInput } : {}),
            ...(ctx.externalActionTarget ? { externalActionTarget: ctx.externalActionTarget } : {}),
            ...(normalizeId(ctx.defaultSessionMachineId)
              ? { defaultSessionMachineId: normalizeId(ctx.defaultSessionMachineId) }
              : {}),
          };
          const capability = await checkDetachedExecutionRunProtocolV2(deps, sessionId, nestedActionOptions, { startAndWait: false });
          if (!capability.ok) return capability;
          const res = await deps.executionRunStreamStart(sessionId, {
            runId: data.runId,
            message: data.message,
            ...(data.displayMessage ? { displayMessage: data.displayMessage } : {}),
            ...(data.resume === true ? { resume: true } : {}),
          }, capability.opts);
          return completeExecutionRunServiceActionResult(actionId, res);
        }

        if (actionId === 'execution.run.stream.read') {
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          if (!deps.executionRunStreamRead) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:execution.run.stream.read' };
          }
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          const capability = await checkDetachedExecutionRunProtocolV2(deps, sessionId, opts, { startAndWait: false });
          if (!capability.ok) return capability;
          const res = await deps.executionRunStreamRead(sessionId, {
            runId: data.runId,
            streamId: data.streamId,
            ...(typeof data.cursor === 'number' ? { cursor: data.cursor } : {}),
            ...(typeof data.maxEvents === 'number' ? { maxEvents: data.maxEvents } : {}),
            ...(data.waitForEvents === true ? { waitForEvents: true } : {}),
          }, capability.opts);
          return completeExecutionRunServiceActionResult(actionId, res);
        }

        if (actionId === 'execution.run.stream.cancel') {
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          if (!deps.executionRunStreamCancel) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:execution.run.stream.cancel' };
          }
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          const capability = await checkDetachedExecutionRunProtocolV2(deps, sessionId, opts, { startAndWait: false });
          if (!capability.ok) return capability;
          const res = await deps.executionRunStreamCancel(sessionId, {
            runId: data.runId,
            streamId: data.streamId,
          }, capability.opts);
          return completeExecutionRunServiceActionResult(actionId, res);
        }

        if (actionId === 'execution.run.cancel_turn') {
          if (!deps.executionRunCancelTurn) return { ok: false, errorCode: 'unsupported_action', error: 'Cancel turn is unavailable' };
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId, ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          const capability = await checkDetachedExecutionRunProtocolV2(deps, sessionId, opts, { startAndWait: false });
          if (!capability.ok) return capability;
          const request = ExecutionRunCancelTurnRequestSchema.parse({
            runId: data.runId, occurrenceId: data.occurrenceId, turnId: data.turnId,
          });
          const res = await deps.executionRunCancelTurn(sessionId, {
            ...request, ...(data.sideQuestion === true ? { sideQuestion: true as const } : {}),
          }, capability.opts);
          return completeExecutionRunServiceActionResult(actionId, res);
        }

        if (actionId === 'execution.run.stop') {
          if (!deps.executionRunStop) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          const capability = await checkDetachedExecutionRunProtocolV2(deps, sessionId, opts, { startAndWait: false });
          if (!capability.ok) return capability;
          const res = await deps.executionRunStop(sessionId, { runId: data.runId, ...(data.sideQuestion === true ? { sideQuestion: true } : {}) }, capability.opts);
          return completeExecutionRunServiceActionResult(actionId, res);
        }

        if (actionId === 'execution.run.permission.respond') {
          if (!deps.executionRunPermissionRespond) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:execution.run.permission.respond' };
          }
          const request = parsed.data as AdmittedActionInputById[typeof actionId];
          let followUp: Parameters<typeof completeOfferedPermissionChoice>[1];
          if ('nativeChoice' in request) {
            const current = await inv.executeFollowUp('execution.run.get', { sessionId: null, runId: request.runId }, ctx);
            if (!current.ok) return current;
            const run = ExecutionRunGetResponseAnswerSchema.safeParse(current.result);
            if (!run.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
            const occurrence = run.data.run.attention?.requests?.find(candidate => candidate.requestId === request.requestId);
            followUp = readOfferedPermissionFollowUp(occurrence?.nativeChoices ?? undefined, request.nativeChoice);
          }
          return await completeOfferedPermissionChoice(
            completeExecutionRunServiceActionResult(actionId, await deps.executionRunPermissionRespond(request, ctx)), followUp,
            (id, input) => inv.executeFollowUp(id, input, ctx),
          );
        }

        if (actionId === 'execution.run.action') {
          if (!deps.executionRunAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          const authority = bindAgentExistingExecutionRunAuthority(ctx, opts);
          if (!authority.ok) return authority.error;
          const nestedActionOptions: ExecutionRunCallOptions = {
            ...(authority.opts ?? {}),
            ...(ctx.authority ? { authority: ctx.authority } : {}),
            ...(ctx.actionCaller ? { actionCaller: ctx.actionCaller } : {}),
            ...(normalizeId(ctx.runtimeAccountId) ? { runtimeAccountId: normalizeId(ctx.runtimeAccountId) } : {}),
            ...(normalizeId(ctx.actionRequestId) ? { actionRequestId: normalizeId(ctx.actionRequestId) } : {}),
            ...(ctx.externalActionCredential ? { externalActionCredential: ctx.externalActionCredential } : {}),
            ...(ctx.externalActionExecutionAuthorization ? { externalActionExecutionAuthorization: ctx.externalActionExecutionAuthorization } : {}),
            ...(ctx.signExternalActionApprovalInput ? { signExternalActionApprovalInput: ctx.signExternalActionApprovalInput } : {}),
            ...(ctx.externalActionTarget ? { externalActionTarget: ctx.externalActionTarget } : {}),
            ...(normalizeId(ctx.defaultSessionMachineId)
              ? { defaultSessionMachineId: normalizeId(ctx.defaultSessionMachineId) }
              : {}),
          };
          const capability = await checkDetachedExecutionRunProtocolV2(deps, sessionId, nestedActionOptions, { startAndWait: false });
          if (!capability.ok) return capability;
          const res = await deps.executionRunAction(sessionId, {
            runId: data.runId,
            actionId: data.actionId,
            ...(data.input === undefined ? {} : { input: data.input }),
          }, capability.opts);
          return completeExecutionRunServiceActionResult(actionId, res);
        }
  return null;
}

export async function dispatchRunsDispatch2(inv: Pick<CoreInvocation, 'actionId' | 'data' | 'parsed' | 'ctx' | 'deps'>): Promise<ActionExecuteResult | null> {
  const { actionId, data, parsed, ctx, deps } = inv;

        if (actionId === 'execution.run.wait') {
          if (!deps.executionRunWait) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          if (typeof data.runId !== 'string') {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          const sessionId = resolveExecutionRunScope(parsed.data, ctx);
          const serverId = resolveServerIdForExecutionRunScope(deps, ctx, sessionId);
          const opts = buildExecutionRunCallOptions(
            ctx.authority,
            serverId,
            ctx.signal,
            sessionId === null ? ctx.defaultSessionId : undefined,
            sessionId === null ? resolveDetachedRunTargetMachineId(ctx) : undefined,
            undefined,
            undefined,
            ctx,
          );
          try {
            const res = await deps.executionRunWait(sessionId, {
              runId: data.runId,
              ...(typeof data.timeoutSeconds === 'number' ? { timeoutSeconds: data.timeoutSeconds } : {}),
              ...(data.condition ? { condition: ExecutionRunWaitConditionSchema.parse(data.condition) } : {}),
              ...(data.after ? { after: ExecutionRunGetResponseSchema.parse(data.after) } : {}),
            }, { ...opts, ...(ctx.onWaitSnapshot ? { onSnapshot: ctx.onWaitSnapshot } : {}) });
            // Keep the cause of a detached Machine refusal outside the code-only observation result.
            const reply = readRecord(res);
            const code = reply.errorCode ?? reply.code;
            if (sessionId === null && reply.ok === false && reply.failureCause !== undefined
                && (code === 'execution_run_target_unavailable' || code === RPC_ERROR_CODES.FORBIDDEN)) {
              return completeExecutionRunRead(actionId, sessionId, res);
            }
            const wait = parseExecutionRunWaitResult(res);
            if (wait.success) return { ok: true, result: wait.data };
            if (reply.ok === true) {
              return {
                ok: false,
                errorCode: 'action_failed',
                error: 'execution_run_wait_result_invalid',
              };
            }
            return completeExecutionRunRead(actionId, sessionId, res);
          } catch (error) {
            if (!isExecutionRunWaitCancellation(error, ctx.signal)) throw error;
            return { ok: true, result: ExecutionRunWaitResultSchema.parse({ ok: false, code: 'cancelled' }) };
          }
        }
  return null;
}

function completeExecutionRunRead(actionId: ActionId, sessionId: string | null, result: unknown): ActionExecuteResult {
  return (sessionId === null ? readExecutionRunMissingMethodRefusal(result) : null)
    ?? completeExecutionRunServiceActionResult(actionId, result);
}
