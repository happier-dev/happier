import { carryActionFailureDiagnostic, completeActionResult } from '../resultProjection.js';
import { isActionExecuteFailure, parseActionExecuteFailure } from '../../actionExecutionResult.js';
import { projectPortableSpawnCapabilitiesPreviewV1 } from '../../../mcp/servers/previewV1.js';
import { resolveSpawnCapabilitiesPreviewPlacementV1 } from '../../specs/sessionCapabilities.js';
import { MACHINE_AGENT_INSTALL_LIST_ACTION_ID_V1 } from '../../actionIds.js';
import { listAgentBackendsWithReadinessV1 } from './agentBackendReadiness.js';
import { DaemonAgentInstallStartRequestSchema, DaemonAgentInstallReadRequestSchema, DaemonAgentInstallCancelRequestSchema } from '../../../daemon/agentInstallJobs.js';
import { ScmDiffSummaryModelSelectorSchema } from '../../../scm/diffSummary.js';
import { LlmTaskRunnerChoiceV1Schema } from '../../../llm/tasks/llmTaskRunnerConfigV1.js';
import { LlmTaskIdV1Schema } from '../../../llm/tasks/llmTaskRunnerSelection.js';
import { resolveActionBackendTargetSelection } from '../../resolveActionBackendTargetSelection.js';
import { readOptionalString } from '../inputReading.js';
import { AgentInventoryProbeInputSchema, type AdmittedActionInputById } from '../../actionSpecs.js';
import { projectAgentModelInventoryLimit } from '../../specs/agentCatalog.js';
import { buildAgentInventorySelectionArgs, readSpawnPreviewDirectory } from '../../../inputs/inputOptions.js';
import { readSessionStartPresetV1 } from '../agentStartAdmission.js';
import { isLaunchProfileV2 } from '../../../profiles/read.js';
import { mergeSessionCapabilitySelectionsV1 } from '../../../reach/sessionCapabilitySelectionV1.js';
import { SessionCapabilitiesGetOutputV1Schema, SessionCapabilitiesSetOutputV1Schema, SpawnCapabilitiesPreviewInputV1Schema, SpawnCapabilitiesPreviewOutputV1Schema, type SessionCapabilitiesSetInputV1 } from '../../specs/sessionCapabilities.js';
import { setSessionCapabilityV1 } from '../sessionCapabilities.js';
import { resolveServerIdForSession } from '../sessionScope.js';
import type { CoreInvocation, DispatchFacts, PreparedCoreAdmission } from '../coreInvocation.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';



export async function dispatchAgentsCatalog(inv: Pick<CoreInvocation, 'actionId' | 'deps' | 'data' | 'parsed' | 'ctx'>): Promise<ActionExecuteResult | null> {
  const { actionId, deps, data, parsed, ctx } = inv;

        if (actionId === 'agents.backends.list') {
          if (!deps.agentsBackendsList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const res = await listAgentBackendsWithReadinessV1(deps, {
            ...(typeof data.includeDisabled === 'boolean' ? { includeDisabled: data.includeDisabled } : {}),
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
            ...((data.machineId) ? { machineId: String(data.machineId) } : {}),
            ...(data.sessionCreateOnly === true ? { sessionCreateOnly: true } : {}),
            ...(typeof data.cloudTargetKey === 'string' ? { cloudTargetKey: data.cloudTargetKey } : {}),
          }, ctx, true);
          return completeActionResult(res);
        }

        if (actionId === 'machines.agents.signIn.start') {
          if (!deps.machineAgentSignInStart) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          const request = parsed.data as AdmittedActionInputById[typeof actionId];
          return completeActionResult(await deps.machineAgentSignInStart({ ...request,
            ...(ctx.serverId ? { serverId: ctx.serverId } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx), { treatReturnedErrorEnvelopeAsFailure: true });
        }
        if (actionId === 'machines.agents.signIn.status') {
          if (!deps.machineAgentSignInStatus) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return completeActionResult(await deps.machineAgentSignInStatus({
            ...(parsed.data as AdmittedActionInputById[typeof actionId]),
            ...(ctx.serverId ? { serverId: ctx.serverId } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx));
        }
        if (actionId === 'machines.agents.signIn.cancel' || actionId === 'machines.agents.signIn.restart') {
          const operation = actionId === 'machines.agents.signIn.cancel' ? deps.machineAgentSignInCancel : deps.machineAgentSignInRestart;
          if (!operation) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return completeActionResult(await operation({ ...(parsed.data as AdmittedActionInputById[typeof actionId]),
            ...(ctx.serverId ? { serverId: ctx.serverId } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx), { treatReturnedErrorEnvelopeAsFailure: true });
        }
        if (actionId === 'machines.agents.install' || actionId === 'machines.agents.uninstall') {
          if (!deps.machineAgentInstallStart) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          const request = DaemonAgentInstallStartRequestSchema.parse({
            agentId: data.agentId, intent: actionId === 'machines.agents.uninstall' ? 'uninstall' : data.intent,
            ...(data.definitionId === undefined ? {} : { definitionId: data.definitionId }),
            consent: data.consent ?? { vendorRecipe: false },
            ...(data.force === undefined ? {} : { force: data.force }),
            ...(actionId === 'machines.agents.install' && data.waitForTerminal !== undefined
              ? { waitForTerminal: data.waitForTerminal } : {}),
          });
          return completeActionResult(await deps.machineAgentInstallStart({
            ...request, machineId: String(data.machineId),
            context: ctx, effectActionId: actionId,
            ...(ctx.serverId ? { serverId: ctx.serverId } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }), { treatReturnedErrorEnvelopeAsFailure: true });
        }
        if (actionId === MACHINE_AGENT_INSTALL_LIST_ACTION_ID_V1) {
          if (!deps.machineAgentInstallList) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          return completeActionResult(await deps.machineAgentInstallList({ machineId: String(data.machineId) }, ctx),
            { treatReturnedErrorEnvelopeAsFailure: true });
        }
        if (actionId === 'machines.agents.install.status') {
          if (!deps.machineAgentInstallRead) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          const request = DaemonAgentInstallReadRequestSchema.parse({ jobId: data.jobId, cursor: data.cursor ?? 0,
            ...(data.waitForTerminal === undefined ? {} : { waitForTerminal: data.waitForTerminal }) });
          return completeActionResult(await deps.machineAgentInstallRead({
            ...request, machineId: String(data.machineId),
            context: ctx, effectActionId: actionId,
            ...(ctx.serverId ? { serverId: ctx.serverId } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }), { treatReturnedErrorEnvelopeAsFailure: true });
        }
        if (actionId === 'machines.agents.install.cancel') {
          if (!deps.machineAgentInstallCancel) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          const request = DaemonAgentInstallCancelRequestSchema.parse({ jobId: data.jobId });
          return completeActionResult(await deps.machineAgentInstallCancel({
            ...request, machineId: String(data.machineId),
            context: ctx, effectActionId: actionId,
            ...(ctx.serverId ? { serverId: ctx.serverId } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }), { treatReturnedErrorEnvelopeAsFailure: true });
        }

        if (actionId === 'agents.models.list') {
          if (!deps.agentsModelsList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          if (data.purpose === 'llm_task_runner') {
            return completeActionResult(await deps.agentsModelsList({ purpose: 'llm_task_runner',
              task: LlmTaskIdV1Schema.parse(data.task),
              ...(data.choice ? { choice: LlmTaskRunnerChoiceV1Schema.parse(data.choice) } : {}),
              ...(typeof data.sessionAgentTargetKey === 'string' ? { sessionAgentTargetKey: data.sessionAgentTargetKey } : {}),
              machineId: String(data.machineId), ...(ctx.serverId ? { serverId: ctx.serverId } : {}),
              ...(ctx.signal ? { signal: ctx.signal } : {}) }, ctx));
          }
          if (data.purpose === 'scm_diff_summary') {
            return completeActionResult(await deps.agentsModelsList({ purpose: 'scm_diff_summary',
              ...(typeof data.discoveryTargetKey === 'string' ? { discoveryTargetKey: data.discoveryTargetKey } : {}),
              ...(data.modelSelector ? { modelSelector: ScmDiffSummaryModelSelectorSchema.parse(data.modelSelector) } : {}),
              machineId: String(data.machineId), ...(ctx.serverId ? { serverId: ctx.serverId } : {}),
              ...(ctx.signal ? { signal: ctx.signal } : {}) }, ctx));
          }
          const resolvedSelection = resolveActionBackendTargetSelection({
            agentId: readOptionalString(data.agentId),
            backendTargetKey: readOptionalString(data.backendTargetKey),
          });
          if (!resolvedSelection.ok) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          const resolvedAgentId = resolvedSelection.selection.agentId;
          const backendTargetKey = resolvedSelection.selection.backendTargetKey;
          if (!resolvedAgentId && !backendTargetKey) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          const res = await deps.agentsModelsList({
            ...(resolvedAgentId ? { agentId: resolvedAgentId } : {}),
            ...((data.machineId) ? { machineId: String(data.machineId) } : {}),
            ...((ctx.serverId) ? { serverId: String(ctx.serverId) } : {}),
            ...(backendTargetKey ? { backendTargetKey } : {}),
            ...(data.probe === undefined ? {} : { probe: AgentInventoryProbeInputSchema.parse(data.probe) }),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx);
          return completeActionResult(projectAgentModelInventoryLimit(res, typeof data.limit === 'number' ? data.limit : undefined));
        }

        if (actionId === 'agents.config_options.list') {
          if (!deps.agentsConfigOptionsList) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:agents.config_options.list' };
          }
          const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId: null, input: data });
          if ('ok' in selectionArgs) return selectionArgs;
          const res = await deps.agentsConfigOptionsList({
            ...selectionArgs,
            ...((data.machineId) ? { machineId: String(data.machineId) } : {}),
            ...((ctx.serverId) ? { serverId: String(ctx.serverId) } : {}),
            ...((data.modelId) ? { modelId: String(data.modelId) } : {}),
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
            ...(data.probe === undefined ? {} : { probe: AgentInventoryProbeInputSchema.parse(data.probe) }),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx);
          return completeActionResult(res);
        }

        if (actionId === 'agents.session_modes.list') {
          if (!deps.agentsSessionModesList) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:agents.session_modes.list' };
          }
          const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId: null, input: data });
          if ('ok' in selectionArgs) return selectionArgs;
          const res = await deps.agentsSessionModesList({
            ...selectionArgs,
            ...((data.machineId) ? { machineId: String(data.machineId) } : {}),
            ...((ctx.serverId) ? { serverId: String(ctx.serverId) } : {}),
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
            ...(data.probe === undefined ? {} : { probe: AgentInventoryProbeInputSchema.parse(data.probe) }),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          }, ctx);
          return completeActionResult(res);
        }

        if (actionId === 'sessions.spawn.profiles.list') {
          if (!deps.spawnProfilesList) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.spawn.profiles.list' };
          }
          const selectionArgs = await buildAgentInventorySelectionArgs({
            deps,
            actionId: null,
            input: data,
            agentScope: 'optional',
          });
          if ('ok' in selectionArgs) return selectionArgs;
          const res = await deps.spawnProfilesList({
            ...selectionArgs,
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
          });
          return completeActionResult(res);
        }

        if (actionId === 'sessions.spawn.connected_services.list') {
          if (!deps.spawnConnectedServicesList) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.spawn.connected_services.list' };
          }
          const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId: null, input: data });
          if ('ok' in selectionArgs) return selectionArgs;
          const res = await deps.spawnConnectedServicesList({
            ...selectionArgs,
            ...((data.machineId) ? { machineId: String(data.machineId) } : {}),
            ...((ctx.serverId) ? { serverId: String(ctx.serverId) } : {}),
            ...(typeof data.includeUnavailable === 'boolean' ? { includeUnavailable: data.includeUnavailable } : {}),
            ...(typeof data.includeDefaults === 'boolean' ? { includeDefaults: data.includeDefaults } : {}),
          }, ctx);
          return completeActionResult(res);
        }

        if (actionId === 'sessions.spawn.capabilities.preview') {
          const authoredInput = SpawnCapabilitiesPreviewInputV1Schema.parse(parsed.data);
          const preset = authoredInput.profileId ? await readSessionStartPresetV1(authoredInput.profileId, deps, ctx) : undefined;
          if (preset && (!preset.ok || preset.profile.enabled === false)) {
            return completeActionResult({ ok: false, reason: 'invalid_input' });
          }
          const setup = preset && isLaunchProfileV2(preset.profile) ? preset.profile : undefined;
          const capabilitySelection = mergeSessionCapabilitySelectionsV1(authoredInput.capabilitySelection, setup?.capabilitySelection);
          const input = capabilitySelection ? { ...authoredInput, capabilitySelection } : authoredInput;
          ctx.signal?.throwIfAborted();
          if (resolveSpawnCapabilitiesPreviewPlacementV1(input) === 'account') {
            const account = await deps.readPortableSpawnCapabilities?.({ agentId: input.agentId }, ctx);
            ctx.signal?.throwIfAborted();
            if (isActionExecuteFailure(account)) return account;
            return completeActionResult(account ? projectPortableSpawnCapabilitiesPreviewV1(input, account) : { ok: false, reason: 'invalid_input' });
          }
          if (!deps.spawnCapabilitiesPreview) return completeActionResult({ ok: false, reason: 'machine_unreachable' });
          const output = await deps.spawnCapabilitiesPreview(input, ctx);
          return parseActionExecuteFailure(output) ?? completeActionResult(SpawnCapabilitiesPreviewOutputV1Schema.parse(output));
        }
        if (actionId === 'session.capabilities.get') {
          if (!deps.sessionCapabilitiesGet) return completeActionResult({ ok: false, code: 'session_unavailable' });
          const output = await deps.sessionCapabilitiesGet(parsed.data as AdmittedActionInputById[typeof actionId], ctx);
          return parseActionExecuteFailure(output) ?? completeActionResult(SessionCapabilitiesGetOutputV1Schema.parse(output));
        }
        if (actionId === 'session.capabilities.set') {
          if (!deps.sessionCapabilities) return completeActionResult({ ok: false, code: 'session_unavailable' });
          const output = await setSessionCapabilityV1({
            port: deps.sessionCapabilities, request: parsed.data as SessionCapabilitiesSetInputV1, context: ctx,
          });
          return carryActionFailureDiagnostic(completeActionResult(SessionCapabilitiesSetOutputV1Schema.parse(output)), output);
        }
        if (actionId === 'sessions.spawn.mcp_servers.preview') {
          if (!deps.spawnMcpServersPreview) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.spawn.mcp_servers.preview' };
          }
          const selectionArgs = await buildAgentInventorySelectionArgs({ deps, actionId: null, input: data });
          if ('ok' in selectionArgs) return selectionArgs;
          const directory = readSpawnPreviewDirectory(data);
          const res = await deps.spawnMcpServersPreview({
            ...selectionArgs,
            ...((data.machineId) ? { machineId: String(data.machineId) } : {}),
            ...(directory ? { directory } : {}),
            ...(Object.prototype.hasOwnProperty.call(data, 'selection') ? { selection: data.selection } : {}),
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
          }, ctx);
          return completeActionResult(res);
        }

        if (actionId === 'session.continuation.inspect') {
          if (!deps.sessionContinuationInspect) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
          const input = parsed.data as AdmittedActionInputById[typeof actionId];
          const serverId = resolveServerIdForSession(deps, ctx, input.sessionId);
          return completeActionResult(await deps.sessionContinuationInspect({ input, context: ctx,
            ...(serverId ? { serverId } : {}),
          }));
        }
  return null;
}
