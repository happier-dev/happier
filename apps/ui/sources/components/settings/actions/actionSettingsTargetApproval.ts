import { pluginActionRequiresPresentUserIntent, pluginActionConfirmationDependsOnInput } from '@happier-dev/protocol/plugins/actions/invocation';
import { followsSavedApprovalDecisionV1, hasInputDependentAgentApprovalDefaultV1, isApprovalRequiredByActionsSettings, resolveActionApprovalRouting, type ActionApprovalPolicyScopeV1 } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { resolveProfiledActionsSettingsV1, type ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { setActionAudiencePolicy, setApprovalProfileActionPolicyV1 } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import { readScopedActionApprovalPreference, setScopedActionApprovalPreference, setActionApprovalOverride,
    actionPolicyAudienceContextV1, type ActionApprovalScopeV1, type ActionSettingsActionId, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import { scmRemotePreferenceAsks } from '@/sync/domains/settings/actionsSettings';
import { normalizeScmRemoteConfirmPolicy } from '@/scm/settings/remoteConfirmationPolicy';
import { ActionIdSchema, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import {
    resolveActionSettingsTargetDefinition,
    isVoiceTargetId,
    type ActionSettingsSurface,
    type ActionSettingsTargetDefinition,
    type ActionSettingsTargetId,
} from './actionSettingsTargetDefinitions';

/** Asking for an approval never asks itself. Deciding one follows a saved choice only where the runtime reads it. */
export function hasActionSettingsApprovalChoice(actionId: ActionSettingsActionId, surface: ActionSettingsSurface): boolean {
    if (actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1) return surface !== 'foreign_session_html' && followsSavedApprovalDecisionV1(surface);
    return actionId !== 'approval.request.create';
}

export function resolveActionSettingsApprovalSurface(
    actionId: ActionSettingsActionId,
    targetId: ActionSettingsTargetId,
    target?: ActionSettingsTargetDefinition,
): ActionSettingsSurface | null {
    const resolvedTarget = resolveActionSettingsTargetDefinition({ actionId, targetId, target });
    if (resolvedTarget.kind === 'surface') {
        return resolvedTarget.surface;
    }

    if (resolvedTarget.kind === 'placement' && resolvedTarget.placement === 'slash_command') {
        return 'ui';
    }

    return null;
}

/** Execution policy is distinct from the placement's visibility control. */
export function resolveActionSettingsExecutionSurface(
    actionId: ActionSettingsActionId,
    targetId: ActionSettingsTargetId,
    target?: ActionSettingsTargetDefinition,
): ReturnType<typeof actionPolicyAudienceContextV1>['surface'] {
    const resolvedTarget = resolveActionSettingsTargetDefinition({ actionId, targetId, target });
    return resolvedTarget.kind === 'surface' ? actionPolicyAudienceContextV1(resolvedTarget.surface).surface
        : isVoiceTargetId(resolvedTarget.id) ? 'voice' : 'ui';
}

/**
 * What the canonical Actions approval policy answers for this target with these
 * settings — the confirmation the runtime will actually apply, not a settings-local
 * restatement of it.
 *
 * Every `ui` target on this screen is an in-app surface, and the app's own Action
 * executor admits those invocations with `authority: 'present_user'` and a host caller
 * (`sync/api/session/sessionAccessApi.ts`, `sync/ops/actions/defaultActionExecutor.ts`).
 * The row and preference serializer must supply that same attribution: own reversible
 * UI actions default direct, while irreversible effects and explicit Ask remain
 * governed by the shared policy. Other surfaces do not acquire host authority here.
 * The canonical policy also determines whether a waiver can change confirmation.
 */
export function getActionTargetApprovalRequired(params: Readonly<{
    settings: ActionsSettingsV1;
    scope?: ActionApprovalScopeV1;
    actionId: ActionSettingsActionId;
    targetId: ActionSettingsTargetId;
    target?: ActionSettingsTargetDefinition;
}>): boolean {
    return getActionTargetApprovalPolicy(params).approvalRequiredByPolicy;
}

/** What a default Ask means for Voice when the person asks: a serious Action is read back first, any other runs at once. */
export type ActionSettingsSpokenDefault = 'reads_back' | 'runs';

export type ActionApprovalProfilePreview = Readonly<{ account: ActionsSettingsV1; profile: ApprovalProfileV1 }>;

/**
 * Projects effective confirmation and whether a waiver can change it from the shared policy. The Source
 * Control preference (`scmRemoteConfirmPolicy`) is the UI default of remote pull and push, so it is part of
 * the answer; `approvalAskedBySourceControl` names the case where it, and nothing in the Actions policy,
 * makes the inherited default ask. `approvalAskedForInput` names a declared input consequence the
 * inherited default still asks for.
 */
export function getActionTargetApprovalPolicy(params: Readonly<{
    settings: ActionsSettingsV1;
    scope?: ActionApprovalScopeV1;
    approvalScope?: ActionApprovalPolicyScopeV1;
    profilePreview?: ActionApprovalProfilePreview;
    actionId: ActionSettingsActionId;
    targetId: ActionSettingsTargetId;
    target?: ActionSettingsTargetDefinition;
    scmRemoteConfirmPolicy?: unknown;
    /** The Account lets Voice answer requests, so a person's own spoken request meets a default Ask without a question. */
    voiceCanApproveRequests?: boolean;
}>): Readonly<{ approvalRequiredByPolicy: boolean; approvalWaivable: boolean; approvalAskedBySourceControl: boolean;
    approvalAskedForInput?: true; spokenDefault?: ActionSettingsSpokenDefault }> {
    const accountSettings = params.profilePreview?.account ?? params.settings;
    const profile = params.profilePreview?.profile;
    const surface = resolveActionSettingsExecutionSurface(params.actionId, params.targetId, params.target);
    const foreign = params.targetId === 'foreign_session_html';
    const context: NonNullable<Parameters<typeof resolveActionApprovalRouting>[0]['context']> = {
        surface,
        ...(foreign ? { authority: 'account_automation' as const, callerSurface: 'foreign_session_html' as const }
            : surface === 'ui' || surface === 'cli' ? { authority: 'present_user' as const, actionCaller: { kind: 'host' as const } } : {}),
    };
    // The same manifest default used by the daemon's contributed Action gate.
    const contributedApprovalDefault = params.target?.contributedAction
        ? pluginActionRequiresPresentUserIntent(params.target.contributedAction, surface, undefined, context.authority)
        : undefined;
    const waivedSettings = profile ? accountSettings : foreign ? setActionAudiencePolicy(accountSettings, params.actionId,
        'foreign_session_html', 'allowed') : params.scope ? setScopedActionApprovalPreference({
        settings: accountSettings, actionId: params.actionId, surface, scope: params.scope, mode: 'waived',
    }) : setActionApprovalOverride({
        settings: accountSettings,
        actionId: params.actionId,
        surface,
        approvalRequired: false,
    });
    const hostId = ActionIdSchema.safeParse(params.actionId);
    const spec = getActionSpec(hostId.success ? hostId.data : 'action.invoke');
    const waivedProfile = profile ? setApprovalProfileActionPolicyV1(accountSettings, profile, params.actionId, surface, 'allowed') : undefined;
    const decidesForPerson = params.actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 && followsSavedApprovalDecisionV1(surface);
    const requiredBy = (actionsSettingsV1: ActionsSettingsV1, scmRemoteConfirmPolicy: unknown, previewProfile = profile) => {
        // The person's own answer needs no choice, so this row is about the callers that answer in their place.
        if (decidesForPerson) return isApprovalRequiredByActionsSettings(params.actionId, previewProfile
            ? resolveProfiledActionsSettingsV1(actionsSettingsV1, undefined, { actionId: params.actionId, boundProfile: {
                profile: previewProfile, resolution: { status: 'available', requestedId: previewProfile.id },
            } }).settings : actionsSettingsV1, { surface, authority: 'account_automation' });
        const routing = resolveActionApprovalRouting({
            actionId: spec.id, profileActionId: params.actionId, spec, settings: actionsSettingsV1,
            context: previewProfile ? { ...context, approvalProfile: {
                profile: previewProfile, resolution: { status: 'available', requestedId: previewProfile.id },
            } } : context,
            approvalScope: params.approvalScope ?? params.scope,
            ...(contributedApprovalDefault === undefined ? {} : {
                defaultConfirmation: contributedApprovalDefault, defaultUiConfirmation: contributedApprovalDefault,
            }),
        });
        return routing.required || routing.uiConfirmationRequired === true
            || scmRemotePreferenceAsks(params.actionId, { actionsSettingsV1, scmRemoteConfirmPolicy: normalizeScmRemoteConfirmPolicy(scmRemoteConfirmPolicy) }, context);
    };
    const approvalRequiredByPolicy = requiredBy(accountSettings, params.scmRemoteConfirmPolicy);
    const asksVoiceByDefault = params.voiceCanApproveRequests === true && !profile && !params.scope
        && resolveActionSettingsApprovalSurface(params.actionId, params.targetId, params.target) === 'voice'
        && requiredBy(setActionApprovalOverride({ settings: accountSettings, actionId: params.actionId, surface, approvalRequired: null }),
            params.scmRemoteConfirmPolicy);
    const serious = params.target?.contributedAction ? contributedApprovalDefault === true : spec.safety === 'danger' || spec.irreversible === true;
    return {
        approvalRequiredByPolicy,
        approvalWaivable: !requiredBy(waivedSettings, params.scmRemoteConfirmPolicy, waivedProfile),
        approvalAskedBySourceControl: approvalRequiredByPolicy && !requiredBy(accountSettings, 'never'),
        ...(asksVoiceByDefault ? { spokenDefault: serious ? 'reads_back' as const : 'runs' as const } : {}),
        // Input-dependent defaults cannot represent an explicit Ask or Allowed choice.
        ...(hasInputDependentAgentApprovalDefaultV1(params.actionId, context)
            || surface === 'ui' && spec.approvalPolicy?.uiConfirmationForInput !== undefined
            || params.target?.contributedAction && pluginActionConfirmationDependsOnInput(
                params.target.contributedAction, surface, context.authority)
            ? { approvalAskedForInput: true as const } : {}),
    };
}

/**
 * Reads the persisted setting, rather than its effective policy result. The
 * settings UI needs this distinction so a person can restore the canonical
 * default after explicitly requiring or waiving approval.
 */
export function getActionTargetApprovalOverride(params: Readonly<{
    settings: ActionsSettingsV1;
    scope?: ActionApprovalScopeV1;
    actionId: ActionSettingsActionId;
    targetId: ActionSettingsTargetId;
    target?: ActionSettingsTargetDefinition;
}>): boolean | null {
    const normalizedSettings = params.settings;
    const surface = resolveActionSettingsApprovalSurface(params.actionId, params.targetId, params.target);
    if (!surface) return null;
    if (surface === 'foreign_session_html') {
        const mode = normalizedSettings.callerSurfacePolicies?.foreign_session_html?.[params.actionId];
        return mode === 'ask_first' ? true : mode === 'allowed' ? false : null;
    }
    if (params.scope) {
        const scoped = readScopedActionApprovalPreference(normalizedSettings, params.actionId, params.scope);
        return scoped?.approvalRequiredSurfaces.includes(surface) ? true
            : scoped?.approvalWaivedSurfaces.includes(surface) ? false : null;
    }
    if (normalizedSettings.actions[params.actionId]?.approvalRequiredSurfaces.includes(surface)) return true;
    if (normalizedSettings.approvalWaivedSurfaces?.[params.actionId]?.includes(surface)) return false;
    return null;
}

export function setActionTargetApprovalRequired(params: Readonly<{
    settings: ActionsSettingsV1;
    scope?: ActionApprovalScopeV1;
    actionId: ActionSettingsActionId;
    targetId: ActionSettingsTargetId;
    target?: ActionSettingsTargetDefinition;
    approvalRequired: boolean | null;
}>): ActionsSettingsV1 {
    const normalizedSettings = params.settings;
    const surface = resolveActionSettingsApprovalSurface(params.actionId, params.targetId, params.target);
    if (!surface) {
        return normalizedSettings;
    }
    if (surface === 'foreign_session_html') return setActionAudiencePolicy(
        normalizedSettings, params.actionId, surface,
        params.approvalRequired === null ? 'default' : params.approvalRequired ? 'ask_first' : 'allowed',
    );

    const approvalRequired = params.approvalRequired === false && !getActionTargetApprovalPolicy(params).approvalWaivable
        ? null : params.approvalRequired;
    if (params.scope) return setScopedActionApprovalPreference({
        settings: normalizedSettings, actionId: params.actionId, scope: params.scope, surface,
        mode: approvalRequired === true ? 'required' : approvalRequired === false ? 'waived' : 'inherit',
    });
    return setActionApprovalOverride({
        settings: normalizedSettings,
        actionId: params.actionId,
        surface,
        approvalRequired,
    });
}
