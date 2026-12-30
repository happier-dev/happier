import { PROJECT_SOURCE_READ_PUBLISHED_SETUP_ROLE_V1 } from '../../specs/projectSourcesActionIdsV1.js';
import { createProjectFromStarter } from './starters.js';
import { PROJECT_STARTER_CREATE_ACTION_ID_V1 } from '../../specs/projectStartersActionIdsV1.js';
import { ProjectStarterCreateInputV1Schema, type ProjectStarterCreateInputV1 } from '../../../projects/starters/createV1.js';
import { PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1 } from '../../specs/projectSourcesActionIdsV1.js';
import { readSourceSetupRequirementsV1 } from '../../../projects/projectSetupChangeV1.js';
import { ArtifactActionOutputSchemasV1 } from '../../../artifacts/artifactActionsV1.js';
import { createActionExecuteFailureError } from '../../actionExecutionResult.js';
import { isWorkspaceActionId } from '../../workspaceActionFamily.js';
import { completeActionResult } from '../resultProjection.js';
import { isProjectActionIdV1, isProjectFiniteActionIdV1, PROJECT_SETUP_SET_ACTION_ID_V1, PROJECT_SETUP_SET_CHILD_ACTION_IDS_V1, TEST_INBOX_ADDRESS_CREATE_ACTION_ID_V1, TEST_INBOX_CODE_READ_ACTION_ID_V1 } from '../../projectActionIdsV1.js';
import { isProjectSetupSetChildInputV1 } from '../../../projects/projectSetupSetV1.js';
import { isProjectDefinitionActionId } from '../../projectDefinitionActionFamily.js';
import type { ProjectContextUpdateInputV1Schema } from '../../../projects/projectContextV1.js';
import { OpenProjectResultV1Schema, type OpenProjectInputV1Schema } from '../../../projects/openProjectV1.js';
import { prepareApprovalRequest } from '../approvalPreparation.js';
import { computeActionReviewDigestV1 } from '../../decisionAuthority.js';
import { isPresentUserHostInvocation, isHomeAdmittedPresentUserHostInvocation } from '../../invocationAuthority.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '../../../json/strictJsonValue.js';
import type { ProjectSessionDefaultsV1 } from '../../../projects/projectSessionDefaultsV1.js';
import { invokeHostReviewedChildV1, readHostAdmittedReviewedParentV1 } from '../deploymentRoleChild.js';
import { isRpcError, readRpcErrorCode, RPC_ERROR_CODES } from '../../../rpc/errors.js';
import { isPluginError } from '../../../plugins/errors.js';
import { type ProjectOrganizationUpdateInputV1Schema, ProjectOrganizationUpdateOutputV1Schema } from '../../../projects/projectOrganizationV1.js';
import type { ProjectSourcesUpdateInputV1Schema } from '../../../projects/sources/projectSourceV1.js';
import { PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1, type ActionId } from '../../actionIds.js';
import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, AdmittedClientActionContext } from '../types.js';
import { executeItemShareActionV1 } from '../itemShares.js';
import type { ItemSharesV1 } from '../../../teams/itemShareRecordV1.js';
import type { CoreInvocation, DispatchFacts, PreparedCoreAdmission } from '../coreInvocation.js';
import type { ActionExecutorDeps } from '../types.js';
import { clientActionUnavailable } from '../../clientDispatchV1.js';
import type { z } from '../../../zodRuntimePolicy.js';
import { getActionSpec, resolveActionExecutionPlacementForInput, type AdmittedActionInputById } from '../../actionSpecs.js';
import type { ProjectWorkspaceUpdateInputV1Schema, ProjectWorkspaceForgetInputV1Schema } from '../../../projects/projectWorkspaceActionsV1.js';
export function projectStarterChildContext(input: ProjectStarterCreateInputV1, childId: ActionId, childInput: unknown,
  context: ActionExecutorContext): ActionExecutorContext {
  return resolveActionExecutionPlacementForInput(getActionSpec(childId), childInput, context.actionCaller, context.surface ?? 'ui') === 'machine'
    ? { ...context, serverId: input.serverId, externalActionTarget: { kind: 'machine', machineId: input.machineId } }
    : context;
}

export async function dispatchProjectsDispatch1(inv: Pick<CoreInvocation, 'actionId' | 'deps' | 'parsed' | 'ctx'> & Readonly<{
  admittedClientContext: AdmittedClientActionContext | undefined;
  executeHostChild: (childId: ActionId, childInput: unknown, childContext: ActionExecutorContext) => Promise<ActionExecuteResult>;
}>): Promise<ActionExecuteResult | null> {
  const { actionId, deps, parsed, ctx, executeHostChild } = inv;
  if (actionId === PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1) {
    const readSource = deps.projectSourcesRead;
    if (!readSource) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
    const input = parsed.data as AdmittedActionInputById[typeof PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1];
    const result = await readSourceSetupRequirementsV1(input, {
      readSource: async ref => {
        const source = await readSource(ref, ctx);
        if ('errorCode' in source) throw createActionExecuteFailureError(source);
        return source;
      },
      readArtifact: async (artifactId, projectSourceId) => {
        const opened = await ctx.hostReviewedChild?.invoke({ action: 'artifact.get', role: PROJECT_SOURCE_READ_PUBLISHED_SETUP_ROLE_V1,
          input: { artifactId, projectSourceId } });
        if (!opened) throw createActionExecuteFailureError({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' });
        if (!opened.ok) throw createActionExecuteFailureError(opened);
        return ArtifactActionOutputSchemasV1['artifact.get'].parse(opened.result).artifact;
      },
    });
    return { ok: true, result };
  }
  if (actionId === PROJECT_SETUP_SET_ACTION_ID_V1) {
    if (!deps.projectsSetupSet) return clientActionUnavailable(actionId);
    const input = parsed.data as AdmittedActionInputById[typeof PROJECT_SETUP_SET_ACTION_ID_V1];
    return { ok: true, result: await deps.projectsSetupSet({ input,
      context: ctx, executeCanonicalAction: (childId, childInput) => {
        if (!isProjectSetupSetChildInputV1(input, childId, childInput, ctx.serverIdentityId ?? undefined)) {
          return Promise.resolve({ ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' });
        }
        return ctx.hostReviewedChild?.invoke({ action: childId, role: childId,
          input: projectNativeJsonValueForTransport(childInput) })
          ?? Promise.resolve({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' });
      } }) };
  }
  if (actionId === PROJECT_STARTER_CREATE_ACTION_ID_V1) {
    const input = ProjectStarterCreateInputV1Schema.safeParse(parsed.data).data;
    if (!input) return { ok: false, errorCode: 'action_operation_unavailable', error: 'action_operation_unavailable' };
    return createProjectFromStarter(input,
      (childId, childInput) => ctx.hostReviewedChild?.invoke({ action: childId, role: childId, input: projectNativeJsonValueForTransport(childInput) })
        ?? Promise.resolve({ ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' }));
  }

        if (isWorkspaceActionId(actionId)) {
          if (!deps.workspaceAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          if (!inv.admittedClientContext) return { ok: false, errorCode: 'action_disabled', error: 'action_disabled' };
          return completeActionResult(await deps.workspaceAction({ actionId, input: parsed.data, context: inv.admittedClientContext,
            ...(ctx.signal ? { signal: ctx.signal } : {}) }));
        }

        if (actionId === 'projects.pages.list') {
          if (!deps.projectsPagesList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const input = parsed.data as AdmittedActionInputById['projects.pages.list'];
          return completeActionResult(await deps.projectsPagesList(input, ctx));
        }

        if (actionId === TEST_INBOX_ADDRESS_CREATE_ACTION_ID_V1) {
          return { ok: true, result: { address: `qa-${globalThis.crypto.randomUUID()}@example.test` } };
        }
        if (actionId === TEST_INBOX_CODE_READ_ACTION_ID_V1
          && !ctx.executionRunWorkflowRunId && ctx.actionCaller?.kind !== 'workflowRun'
          && (ctx.actionCaller?.kind === 'session' || (ctx.surface !== 'cli' && ctx.surface !== 'rpc' && ctx.surface !== 'api'))) {
          return { ok: false, errorCode: 'test_inbox_workflow_required', error: 'test_inbox_workflow_required' };
        }
        if (isProjectActionIdV1(actionId)) {
          if (!deps.projectAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const reviewedParent = isProjectFiniteActionIdV1(actionId)
            ? readHostAdmittedReviewedParentV1(ctx.hostReviewedChild) : null;
          return completeActionResult(await deps.projectAction({ actionId, input: parsed.data, context: ctx,
            // The placement owner selects the exact Source and Worker reads.
            // The parent's review covers these reads; their own Home and Machine still authorize access.
            executeCanonicalAction: (nestedActionId, nestedInput) => reviewedParent
              ? invokeHostReviewedChildV1({
                parent: reviewedParent, context: ctx,
                child: { action: nestedActionId, role: nestedActionId, input: projectNativeJsonValueForTransport(nestedInput) },
                execute: (input, context, id) => executeHostChild(id, input, context),
              })
              : executeHostChild(nestedActionId, nestedInput, ctx),
          }));
        }

        if (isProjectDefinitionActionId(actionId)) {
          if (!deps.projectDefinitionAction) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          return completeActionResult(await deps.projectDefinitionAction({ actionId, input: parsed.data, context: ctx }));
        }
  return null;
}

export async function dispatchProjectsDispatch2(inv: Pick<CoreInvocation, 'actionId' | 'deps' | 'data' | 'ctx'>): Promise<ActionExecuteResult | null> {
  const { actionId, deps, data, ctx } = inv;

        if (actionId === PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1) {
          if (!deps.projectsSessionDefaultsGet) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          return completeActionResult(await deps.projectsSessionDefaultsGet(data as AdmittedActionInputById[typeof PROJECT_SESSION_DEFAULTS_GET_ACTION_ID_V1], ctx));
        }

        if (actionId === 'paths.list_recent') {
          if (!deps.pathsListRecent) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const res = await deps.pathsListRecent({
            ...((data.machineId) ? { machineId: String(data.machineId) } : {}),
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
          });
          return completeActionResult(res);
        }

        if (actionId === 'projects.context.update') {
          if (!deps.projectsContextUpdate) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.context.update' };
          // The domain conflict carries the row revision required for the editor's next submission.
          return { ok: true, result: await deps.projectsContextUpdate(data as z.infer<typeof ProjectContextUpdateInputV1Schema>, ctx) };
        }

        if (actionId === 'projects.open') {
          if (!deps.projectsOpen) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.open' };
          const input = data as z.infer<typeof OpenProjectInputV1Schema>;
          if (ctx.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
          try {
            const result = await deps.projectsOpen(input, ctx);
            const opened = OpenProjectResultV1Schema.safeParse(result);
            if (opened.success && opened.data.kind === 'refused'
              && opened.data.code === 'workspace_private_checkout_review_required' && opened.data.effectAttempted === false
              && opened.data.destinationReview && input.materialization.kind === 'clone' && ctx.surface === 'ui'
              && (isPresentUserHostInvocation(ctx) || isHomeAdmittedPresentUserHostInvocation(ctx, actionId))) {
              const destination = opened.data.destinationReview;
              const reviewedInput = { ...input, materialization: { ...input.materialization,
                destinationParentPath: destination.destinationParentPath, destinationDirectoryName: destination.destinationDirectoryName } };
              // The native owner supplies only its requester's prepared destination. Reuse the same
              // approval builder and digest that the receiving executor checks on the new invocation.
              const review = await prepareApprovalRequest({ deps, actionId, input: reviewedInput, actionArgs: reviewedInput, context: ctx });
              if (review && 'ok' in review) return review;
              if (review) return { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
                details: { review: projectNativeJsonValueForTransport(review), reviewDigest: computeActionReviewDigestV1(actionId, review) } };
            }
            return completeActionResult(result);
          } catch (error) {
            const code = readRpcErrorCode(error);
            // These acknowledgements prove refusal before the handler can execute.
            // Transport loss, cancellation after dispatch and malformed acceptance do not.
            if (code === RPC_ERROR_CODES.METHOD_NOT_FOUND || code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE
              || code === RPC_ERROR_CODES.UPDATE_REQUIRED || code === RPC_ERROR_CODES.FORBIDDEN) {
              const failureCause = isPluginError(error) ? error.data.failureCause : isRpcError(error) ? error.failureCause : undefined;
              return completeActionResult({ kind: 'refused', code, ...(failureCause ? { failureCause } : {}) });
            }
            return completeActionResult({ kind: 'outcomeUnknown' });
          }
        }

        if (actionId === 'projects.visibility.set') {
          if (!deps.projectsVisibilitySet) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.visibility.set' };
          return { ok: true, result: await deps.projectsVisibilitySet(data as AdmittedActionInputById['projects.visibility.set'], ctx) };
        }

        if (actionId === 'projects.organization.update') {
          if (!deps.projectsOrganizationUpdate) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.organization.update' };
          // Domain conflicts retain their observed revision; thrown failures still use the Action envelope.
          return { ok: true, result: ProjectOrganizationUpdateOutputV1Schema.parse(
            await deps.projectsOrganizationUpdate(data as z.infer<typeof ProjectOrganizationUpdateInputV1Schema>, ctx)) };
        }

        if (actionId === 'projects.workspace.update') {
          if (!deps.projectsWorkspaceUpdate) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.workspace.update' };
          const { ProjectWorkspaceUpdateOutputV1Schema } = await import('../../../projects/projectWorkspaceActionsV1.js');
          const input = data as z.infer<typeof ProjectWorkspaceUpdateInputV1Schema>;
          return completeActionResult(ProjectWorkspaceUpdateOutputV1Schema.parse(await deps.projectsWorkspaceUpdate(input, ctx)));
        }

        if (actionId === 'projects.services.pin') {
          if (!deps.projectsServicesPin) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.services.pin' };
          const { ProjectServicesPinOutputV1Schema } = await import('../../../projects/projectServicesActionsV1.js');
          return completeActionResult(ProjectServicesPinOutputV1Schema.parse(
            await deps.projectsServicesPin(data as AdmittedActionInputById['projects.services.pin'], ctx)));
        }

        if (actionId === 'projects.workspace.forget') {
          if (!deps.projectsWorkspaceForget) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.workspace.forget' };
          const { ProjectWorkspaceForgetOutputV1Schema } = await import('../../../projects/projectWorkspaceActionsV1.js');
          const input = data as z.infer<typeof ProjectWorkspaceForgetInputV1Schema>;
          return completeActionResult(ProjectWorkspaceForgetOutputV1Schema.parse(await deps.projectsWorkspaceForget(input, ctx)));
        }

        if (actionId === 'projects.list') {
          const projectsList = deps.projectsList;
          if (!projectsList) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.list' };
          }
          const res = await projectsList(data as AdmittedActionInputById['projects.list'], ctx);
          return completeActionResult(res);
        }
  return null;
}

type ProjectDefaultsApprovalFacts = Pick<ActionExecutorContext, 'approvalProfileChange' | 'projectSessionDefaultsPermissionChange'>;

function compareProjectDefaultsForApproval(
  defaults: ProjectSessionDefaultsV1 | null | undefined,
  current: ProjectSessionDefaultsV1 | null | undefined,
): ProjectDefaultsApprovalFacts {
  return {
    ...(defaults?.approvalProfileId !== current?.approvalProfileId && { approvalProfileChange: true }),
    ...((defaults?.startAsPresetId !== current?.startAsPresetId
      || !sameStrictJsonValue(defaults?.permissionModeByAgentTargetKey ?? {}, current?.permissionModeByAgentTargetKey ?? {})) && { projectSessionDefaultsPermissionChange: true }),
  };
}

export async function readProjectSourceDefaultsApprovalFacts(
  input: z.infer<typeof ProjectSourcesUpdateInputV1Schema>,
  readSource: ActionExecutorDeps['projectSourcesRead'],
  context: ActionExecutorContext,
): Promise<ProjectDefaultsApprovalFacts | ActionExecuteFailure> {
  const patch = input.patch.sessionDefaults;
  if (!patch) return {};
  // The leaf CAS guarantees there is no incumbent when this creation succeeds.
  if (patch.expectedRevision === 'absent') return compareProjectDefaultsForApproval(patch.defaults, undefined);
  if (!readSource) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:projects.sources.read' };
  const current = await readSource({ serverId: input.serverId, sourceId: input.sourceId },
    { ...context, onTransportIssued: undefined });
  if ('errorCode' in current) return current;
  if (!current.ok) return { ok: false, errorCode: current.error, error: current.error };
  return current.sessionDefaults?.revision === patch.expectedRevision
    ? compareProjectDefaultsForApproval(patch.defaults, current.sessionDefaults.defaults) : { approvalProfileChange: true };
}

/** The personal sibling of the Source default above: same patch, read from the person's own Project row. */
export async function readProjectOrganizationDefaultsApprovalFacts(
  input: z.infer<typeof ProjectOrganizationUpdateInputV1Schema>,
  readDefaults: ActionExecutorDeps['projectsSessionDefaultsGet'],
  context: ActionExecutorContext,
): Promise<ProjectDefaultsApprovalFacts> {
  const patch = input.sessionDefaults;
  if (!patch) return {};
  if (patch.expectedRevision === 'absent') return compareProjectDefaultsForApproval(patch.defaults, undefined);
  const current = await readDefaults?.({ projectRef: input.projectRef }, { ...context, onTransportIssued: undefined });
  const row = current && !('ok' in current) ? current.personalDefaultsRow : null;
  // An unreadable or moved row cannot show that the profile stays the same.
  return row?.revision === patch.expectedRevision
    ? compareProjectDefaultsForApproval(patch.defaults, row.defaults) : { approvalProfileChange: true };
}

/** The person's own record of whom they share a Project with is kept with the change itself. */
const executeProjectSourceShare = <Result>({ actionId, deps, data, ctx }: Pick<CoreInvocation, 'actionId' | 'deps' | 'data' | 'ctx'>,
  callHome: (shares?: ItemSharesV1) => Promise<Result>) => executeItemShareActionV1({ actionId, input: data, callHome,
  openRecord: async itemKind => await deps.itemShareRecord?.({ actionId, itemKind }, ctx) ?? { mode: 'needs_key' } });

export async function dispatchProjectsDispatch3(inv: Pick<CoreInvocation, 'actionId' | 'deps' | 'data' | 'ctx'>): Promise<ActionExecuteResult | null> {
  const { actionId, deps, data, ctx } = inv;
        if (actionId === 'projects.sources.moveToTeam') {
          if (!deps.projectSourcesMoveToTeam) return clientActionUnavailable(actionId);
          return completeActionResult(await deps.projectSourcesMoveToTeam(data as AdmittedActionInputById['projects.sources.moveToTeam'], ctx));
        }
        if (actionId === 'projects.sources.list') {
          if (!deps.projectSourcesList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const result = await deps.projectSourcesList(data as AdmittedActionInputById['projects.sources.list'], ctx);
          return 'errorCode' in result ? result : { ok: true, result };
        }
        if (actionId === 'projects.sources.read') {
          if (!deps.projectSourcesRead) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const result = await deps.projectSourcesRead(data as AdmittedActionInputById['projects.sources.read'], ctx);
          return 'errorCode' in result ? result : { ok: true, result };
        }
        if (actionId === 'projects.sources.create') {
          if (!deps.projectSourcesCreate) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const { checkout, ...sourceInput } = data as AdmittedActionInputById['projects.sources.create'];
          if (checkout && !deps.linkCreatedProjectSource) return clientActionUnavailable(actionId);
          const { projectSourcesCreate } = deps;
          const result = await executeProjectSourceShare({ actionId, deps, data: sourceInput, ctx }, () => projectSourcesCreate(sourceInput, ctx));
          if ('errorCode' in result) return result;
          if (!checkout || !result.ok || !deps.linkCreatedProjectSource) return { ok: true, result };
          const link = await deps.linkCreatedProjectSource({ checkout, source: result.source }, ctx);
          return { ok: true, result: { ...result, checkout: link } };
        }
        if (actionId === 'projects.sources.update') {
          if (!deps.projectSourcesUpdate) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const { projectSourcesUpdate } = deps;
          const result = await executeProjectSourceShare(inv, shares => projectSourcesUpdate(data as z.infer<typeof ProjectSourcesUpdateInputV1Schema>, ctx, shares));
          return 'errorCode' in result ? result : { ok: true, result };
        }
        if (actionId === 'projects.sources.delete') {
          if (!deps.projectSourcesDelete) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const result = await deps.projectSourcesDelete(data as AdmittedActionInputById['projects.sources.delete'], ctx);
          return 'errorCode' in result ? result : { ok: true, result };
        }
  return null;
}
