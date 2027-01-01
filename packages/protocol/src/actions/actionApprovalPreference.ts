import { readWorkflowTokenApprovalSurface, resolveApprovalSurface } from './actionApprovalSurface.js';
import { projectEffectiveEnvironmentApprovalScopeV1, readScopedActionApprovalPreference, type ActionSettingsActionId, type ActionsSettingsV1 } from './actionSettings.js';
import type { ActionApprovalPolicyScopeV1, readPersonsYesV1 } from './actionApprovalPolicy.js';
import type { ActionExecutorContext } from './executor/types.js';

/** The explicit preference in the supplied policy view, using the admitted scope. */
export function readExplicitActionApprovalPreferenceFromSettingsV1(
  actionId: ActionSettingsActionId,
  settings: ActionsSettingsV1,
  ctx?: Pick<ActionExecutorContext, 'surface' | 'callerSurface' | 'actionCaller' | 'externalActionExecutionAuthorization'> | null,
  approvalScope?: ActionApprovalPolicyScopeV1,
  ignoreGlobalWaiver = false,
  personsYes?: ReturnType<typeof readPersonsYesV1>,
): boolean | undefined {
  if (ctx?.callerSurface === 'foreign_session_html') {
    const choice = settings.callerSurfacePolicies?.foreign_session_html?.[actionId];
    return choice === undefined ? undefined : choice === 'ask_first';
  }
  const tokenSurface = readWorkflowTokenApprovalSurface(ctx, 'saved_approval');
  // The signed audience contributes only a saved Ask that the token has yet to answer.
  if (ctx?.surface === 'plugin' && tokenSurface && personsYes !== 'named_token'
    && readExplicitActionApprovalPreferenceFromSettingsV1(actionId, settings, { surface: tokenSurface }, approvalScope, true) === true) return true;
  const rawSurface = ctx?.surface === 'agent' ? tokenSurface ?? ctx.surface : ctx?.surface;
  const surface = rawSurface === ctx?.surface ? resolveApprovalSurface(ctx) : resolveApprovalSurface({ surface: rawSurface });
  const scoped = approvalScope ? readScopedActionApprovalPreference(settings, actionId, approvalScope) : undefined;
  if (surface.kind !== 'ambiguous') {
    if (scoped?.approvalRequiredSurfaces.includes(surface.surface)) return true;
    // A child's explicit Ask can tighten the inherited template's choice.
    const effective = approvalScope?.kind === 'environment' && approvalScope.inheritedEnvironmentId
      ? readScopedActionApprovalPreference(settings, actionId, projectEffectiveEnvironmentApprovalScopeV1(approvalScope))
      : scoped;
    if (effective?.approvalRequiredSurfaces.includes(surface.surface)) return true;
    if (effective?.approvalWaivedSurfaces.includes(surface.surface)) return false;
  }
  const required = settings.actions?.[actionId]?.approvalRequiredSurfaces ?? [];
  if (typeof rawSurface === 'string' && required.some(requiredSurface => requiredSurface === rawSurface)) return true;
  if (ignoreGlobalWaiver || approvalScope?.kind === 'plugin_target') return undefined;
  const waived = settings.approvalWaivedSurfaces?.[actionId] ?? [];
  if (surface.kind !== 'ambiguous' && waived.includes(surface.surface)) return false;
  return undefined;
}
