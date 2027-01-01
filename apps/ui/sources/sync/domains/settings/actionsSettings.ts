import { SCM_REMOTE_PUSH_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionSettingsActionId } from '@happier-dev/protocol/actions/actionSettings';
import { isActionEnabledByActionsSettings, normalizeActionsSettingsV1, type ActionEnablementContext, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { isApprovalRequiredByActionsSettings, readExplicitActionApprovalPreferenceV1, resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

import { isExecutionRunsFeatureAction } from '@/sync/domains/actions/isExecutionRunsFeatureAction';
import { resolveLocalFeaturePolicyEnabled } from '@/sync/domains/features/featureLocalPolicy';
import { normalizeScmRemoteConfirmPolicy, shouldConfirmRemoteOperation } from '@/scm/settings/remoteConfirmationPolicy';
import { storage } from '@/sync/domains/state/storage';
import { loadAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from './scope/accountSettingsScope';
import { settingsDefaults, settingsParse, type Settings } from './settings';

export type ActionSettingsAccountSnapshot = Readonly<Partial<Settings>>;
const defaultActionPolicy = normalizeActionsSettingsV1(undefined);
type ActionSettingsState = Readonly<{ settings?: ActionSettingsAccountSnapshot | null }>;

/** Account ingress admits policy; render and invocation consumers retain that admitted value. */
export function resolveActionsSettingsV1FromState(state: ActionSettingsState): ActionsSettingsV1 {
    return state.settings?.actionsSettingsV1 ?? defaultActionPolicy;
}

export function isActionEnabledInState(
    state: ActionSettingsState,
    actionId: ActionId,
    ctx?: ActionEnablementContext,
): boolean {
    const settingsState = {
        experiments: state.settings?.experiments ?? settingsDefaults.experiments,
        featureToggles: state.settings?.featureToggles ?? settingsDefaults.featureToggles,
    };
    if (isExecutionRunsFeatureAction(actionId) && !resolveLocalFeaturePolicyEnabled('execution.runs', settingsState)) {
        return false;
    }

    const settings = resolveActionsSettingsV1FromState(state);
    return isActionEnabledByActionsSettings(actionId, settings, ctx);
}

type ApprovalContext = Parameters<typeof isApprovalRequiredByActionsSettings>[2];

/** The person's Source Control preference (`scmRemoteConfirmPolicy`, kept from 0.2) asks for this remote Action on the UI. */
function scmRemotePreferenceDefaultAsk(actionId: ActionSettingsActionId, accountSettings: ActionSettingsAccountSnapshot | null | undefined): boolean {
    const kind = actionId === 'scm.remote.pull' ? 'pull' : actionId === SCM_REMOTE_PUSH_ACTION_ID_V1 ? 'push' : null;
    if (!kind) return false;
    if (resolveActionsSettingsV1FromState({ settings: accountSettings }).approvalWaivedSurfaces?.[actionId]?.includes('ui')) return false;
    return shouldConfirmRemoteOperation(normalizeScmRemoteConfirmPolicy(accountSettings?.scmRemoteConfirmPolicy), kind);
}

/**
 * The Source Control preference as the remote pull and push Actions' UI default, for Settings' inherited
 * answer: a present person's UI press asks once, in place, unless the person already answered this exact
 * press in a dialog of their own (`presentUserConfirmation`) or set the Action to Allowed.
 */
export function scmRemotePreferenceAsks(
    actionId: ActionSettingsActionId,
    accountSettings: ActionSettingsAccountSnapshot | null | undefined,
    ctx: ApprovalContext,
): boolean {
    if (ctx?.surface !== 'ui' || ctx.authority !== 'present_user') return false;
    if (ctx.presentUserConfirmation?.actionId === actionId) return false;
    return scmRemotePreferenceDefaultAsk(actionId, accountSettings);
}

/**
 * The Actions settings the UI host routes with: the person's Action policy plus the Source Control
 * preference as a UI Ask on remote pull and push (the shared router answers it in place for the
 * person's own press, and an exact confirmed press answers it).
 */
export function resolveExecutorActionsSettingsV1(accountSettings: ActionSettingsAccountSnapshot | null | undefined): ActionsSettingsV1 {
    const withScmAsk = (settings: ActionsSettingsV1, actionId: ActionSettingsActionId): ActionsSettingsV1 => {
        const row = settings.actions[actionId];
        if (!scmRemotePreferenceDefaultAsk(actionId, accountSettings) || row?.approvalRequiredSurfaces.includes('ui')) return settings;
        return normalizeActionsSettingsV1({ ...settings, actions: { ...settings.actions,
            [actionId]: { ...(row ?? {}), approvalRequiredSurfaces: [...(row?.approvalRequiredSurfaces ?? []), 'ui'] } } });
    };
    return withScmAsk(withScmAsk(resolveActionsSettingsV1FromState({ settings: accountSettings }), 'scm.remote.pull'),
        SCM_REMOTE_PUSH_ACTION_ID_V1);
}

/**
 * Whether an Action invocation needs approval under the person's Account settings, as the UI host's
 * router sees them (`resolveExecutorActionsSettingsV1`). The one resolver for every UI prediction.
 */
export function isActionApprovalRequiredByAccountSettings(
    actionId: ActionSettingsActionId,
    accountSettings: ActionSettingsAccountSnapshot | null | undefined,
    ctx: ApprovalContext,
    options?: Readonly<{ defaultSafety?: Parameters<typeof isApprovalRequiredByActionsSettings>[3]; contributedApprovalDefault?: boolean; input?: unknown;
      approvedOperation?: Parameters<typeof isApprovalRequiredByActionsSettings>[8]; approvalScope?: Parameters<typeof isApprovalRequiredByActionsSettings>[9] }>,
): boolean {
    return isApprovalRequiredByActionsSettings(
        actionId, resolveExecutorActionsSettingsV1(accountSettings), ctx,
        options?.defaultSafety, options?.contributedApprovalDefault, options?.input, undefined,
        undefined, options?.approvedOperation, options?.approvalScope,
    );
}

/** The person's own Ask-first policy for one Action on one invoking surface. */
export function isActionApprovalRequiredInState(
    state: ActionSettingsState,
    actionId: ActionSettingsActionId,
    ctx: ApprovalContext,
    contributedApprovalDefault?: boolean,
): boolean {
    return isActionApprovalRequiredByAccountSettings(
        actionId, state.settings, ctx, { contributedApprovalDefault });
}

/** Whether the person saved Ask for an Action: what still asks after they shared the window themselves. */
export function isActionApprovalSavedAsRequiredInState(state: ActionSettingsState, actionId: ActionSettingsActionId, ctx: ApprovalContext,
    approvalScope?: Parameters<typeof readExplicitActionApprovalPreferenceV1>[3]): boolean {
    return readExplicitActionApprovalPreferenceV1(actionId, resolveExecutorActionsSettingsV1(state.settings), ctx, approvalScope) === true;
}

/**
 * The Account settings this device already holds for one exact Account: the focused store, else its synchronized
 * persisted copy. The UI Action host reads these first; `null` means only a server read can answer.
 */
export function readHeldAccountSettings(
    scope: AccountSettingsScope,
    options?: Readonly<{ requireSynchronized?: boolean }>,
): Settings | null {
    const state = storage.getState();
    if (areAccountSettingsScopesEqual(state.settingsScope, scope)
        && (!options?.requireSynchronized || state.settingsVersion !== null)) return state.settings;
    const persisted = loadAccountSettings(scope);
    return persisted.version === null ? null : settingsParse(persisted.settings);
}

/** The person's Ask-first policy for one Action in one exact Account; Asks while this device holds no settings for it. */
export function isActionApprovalRequiredForAccount(actionId: ActionSettingsActionId, ctx: ApprovalContext, scope: AccountSettingsScope): boolean {
    const settings = readHeldAccountSettings(scope);
    return settings === null || isActionApprovalRequiredByAccountSettings(actionId, settings, ctx);
}

/**
 * Whether running this Action asks the person first, from the same captured Home settings and routing as the UI
 * Action host: an approval, or the confirmation the Action itself asks of a person's own press.
 */
export async function isActionApprovalRequiredForHome(
    actionId: ActionId,
    ctx: Parameters<typeof isApprovalRequiredByActionsSettings>[2],
    serverId?: string | null,
): Promise<boolean> {
    const asks = (accountSettings: ActionSettingsAccountSnapshot | null | undefined): boolean => {
        const routing = resolveActionApprovalRouting({
            actionId, spec: getActionSpec(actionId), settings: resolveExecutorActionsSettingsV1(accountSettings), context: ctx,
        });
        return routing.required || routing.uiConfirmationRequired === true;
    };
    return asks(serverId ? await readHomeAccountSettings(serverId) : storage.getState().settings);
}

/** Whether the person saved Ask for this Action on one Home, for all or for this place: what still asks after they reviewed the exact change. */
export async function isActionApprovalSavedAsRequiredForHome(actionId: ActionId, ctx: ApprovalContext, serverId: string,
    approvalScope?: Parameters<typeof readExplicitActionApprovalPreferenceV1>[3]): Promise<boolean> {
    return isActionApprovalSavedAsRequiredInState({ settings: await readHomeAccountSettings(serverId) }, actionId, ctx, approvalScope);
}

async function readHomeAccountSettings(serverId: string): Promise<ActionSettingsAccountSnapshot | null> {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const settings = await account.readSettings();
        account.assertCurrent();
        return settings;
    } finally {
        account.dispose();
    }
}
