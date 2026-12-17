import { DEFAULT_ACTIONS_SETTINGS_V1 } from '@happier-dev/protocol/account/settings/accountSettings';
import { projectPluginActionReadOnlySideEffectClass } from '@happier-dev/protocol/plugins/actions/readOnly';
import { applyActionPolicyMutation } from '@happier-dev/protocol/actions/actionAudiencePolicy';
import { isActionEnabledOnContextV1, isActionGloballyEnabledByActionsSettingsV1, isActionSettingsOptInPlacement,
    type ActionSettingsActionId, type ActionSettingsOverride, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import {
    resolveActionSettingsTargetDefinition,
    type ActionSettingsTargetDefinition,
    type ActionSettingsTargetId,
} from './actionSettingsTargetDefinitions';

export function readActionSettingsEnablementDefinition(
    id: ActionSettingsActionId,
    action: ActionSettingsTargetDefinition['contributedAction'],
): import('@happier-dev/protocol/actions/actionSettings').ReadOnlyActionDefinitionV1 | undefined {
    if (!action) return undefined;
    return {
        id,
        safety: action.dangerLevel === 'safe' ? 'safe' : 'danger',
        sideEffectClass: projectPluginActionReadOnlySideEffectClass(action.readOnly),
        returnsContent: action.returnsContent,
    };
}

export function getActionSettingsTargetPreferenceSelected(params: Readonly<{
    settings: ActionsSettingsV1;
    actionId: ActionSettingsActionId;
    targetId: ActionSettingsTargetId;
    target?: ActionSettingsTargetDefinition;
}>): boolean {
    // Selection is a hot read path. Its typed callers already crossed the settings
    // normalization boundary, so reparsing here multiplies full-document work by every target.
    const target = resolveActionSettingsTargetDefinition(params);
    if ((params.settings.profileActionDefaults || (target.kind === 'surface' && target.surface === 'foreign_session_html'))
        && !isActionGloballyEnabledByActionsSettingsV1(
            params.actionId, params.settings, readActionSettingsEnablementDefinition(params.actionId, target.contributedAction),
        )) return false;

    return getTargetSelection(params.actionId, params.settings, params.settings.actions[params.actionId], target);
}

const FOREIGN_SESSION_CONTEXT = { surface: 'ui', callerSurface: 'foreign_session_html' } as const;

function getTargetSelection(
    actionId: ActionSettingsActionId,
    account: Pick<ActionsSettingsV1, 'callerSurfacePolicies'>,
    actionEntry: ActionSettingsOverride | undefined,
    target: ActionSettingsTargetDefinition,
): boolean {
    if (target.kind === 'placement') {
        if (isActionSettingsOptInPlacement(target.placement)) {
            return actionEntry?.enabledPlacements.includes(target.placement) === true;
        }
        return actionEntry?.disabledPlacements.includes(target.placement) !== true;
    }

    if (target.surface === 'foreign_session_html') return isActionEnabledOnContextV1(
        actionId, account, actionEntry, FOREIGN_SESSION_CONTEXT,
    );
    return actionEntry?.disabledSurfaces.includes(target.surface) !== true;
}

/**
 * The selection a target has when its Action carries only the shipped default (opt-in placements start off; a few
 * human-decision Actions ship with their agent target off).
 */
export function getActionSettingsTargetDefaultSelected(params: Readonly<{
    account: ActionsSettingsV1;
    actionId: ActionSettingsActionId;
    targetId: ActionSettingsTargetId;
    target?: ActionSettingsTargetDefinition;
}>): boolean {
    const target = resolveActionSettingsTargetDefinition(params);
    const shipped = DEFAULT_ACTIONS_SETTINGS_V1.actions[params.actionId];
    if (target.kind === 'surface' && target.surface === 'foreign_session_html' && shipped?.enabled === false) return false;
    return getTargetSelection(params.actionId, params.account, shipped, target);
}

export function getActionSettingsTargetSelected(params: Readonly<{
    settings: ActionsSettingsV1;
    actionEnabled: boolean;
    actionId: ActionSettingsActionId;
    targetId: ActionSettingsTargetId;
    target?: ActionSettingsTargetDefinition;
}>): boolean {
    return params.actionEnabled && getTargetSelection(
        params.actionId, params.settings, params.settings.actions[params.actionId], resolveActionSettingsTargetDefinition(params),
    );
}

export function setActionEnabled(params: Readonly<{
    settings: ActionsSettingsV1;
    actionId: ActionSettingsActionId;
    enabled: boolean;
}>): ActionsSettingsV1 {
    return applyActionPolicyMutation(params.settings, {
        actionId: params.actionId, change: { kind: 'enabled', enabled: params.enabled },
    }).settings;
}

export function setActionTargetSelected(params: Readonly<{
    settings: ActionsSettingsV1;
    actionId: ActionSettingsActionId;
    targetId: ActionSettingsTargetId;
    target?: ActionSettingsTargetDefinition;
    selected: boolean;
}>): ActionsSettingsV1 {
    const target = resolveActionSettingsTargetDefinition(params);
    return applyActionPolicyMutation(params.settings, {
        actionId: params.actionId,
        change: target.kind === 'placement'
            ? { kind: 'placement', placement: target.placement, enabled: params.selected }
            : { kind: 'audience_enabled', audience: target.surface, enabled: params.selected },
    }).settings;
}
