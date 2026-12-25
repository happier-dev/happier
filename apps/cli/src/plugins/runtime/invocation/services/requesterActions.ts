import { EXECUTION_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AUTOMATION_EVENT_ACTION_IDS_V1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';

import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readRequesterAccountActionContext, resolveReceivedSessionRequester } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterSettingsUnavailableError, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

import type { PluginActionsHostExecutor } from './actions';

type ActionsExecutor = ReturnType<typeof createCliActionExecutorFromCredentials>;

/** Happier's own tools for plugins and their Agents: decides whose sign-in each call uses. */
export function createRequesterActionsHostExecutor(
    options: Parameters<typeof createCliActionExecutorFromCredentials>[0], ownExecutor: ActionsExecutor): PluginActionsHostExecutor {
    // A built-in Action follows the rule of contributed Account Actions and Session reads: only work of
    // this runtime's own Account uses its sign-in. Another person's admitted work uses the one they brought.
    const resolvePluginActionRequester = (context: Parameters<PluginActionsHostExecutor['execute']>[2]):
        SavedSecretOperationContextV1 | 'unavailable' | null => {
        const ownAccountId = readAccountIdFromToken(options.credentials.token);
        const requester = resolveReceivedSessionRequester(context);
        if (requester && requester !== 'unavailable') {
            if (readAccountIdFromToken(requester.credentials.token) === ownAccountId) return null;
            return 'savedSecretOperationContext' in requester ? requester.savedSecretOperationContext : 'unavailable';
        }
        // On somebody else's computer a person's own Session already runs with their sign-in.
        const named = [readAdmittedActionRequesterAccountId(context), context?.callerInputAuthorization?.binding.accountId,
            context?.machineAdmission?.actorAccountId].filter(id => id !== undefined);
        if (!ownAccountId || !named.length) return requester;
        return named.some(id => id !== ownAccountId) ? 'unavailable' : null;
    };
    /** Who answers a tool: this computer itself, the requester's own Session, or an Account, which needs a sign-in of theirs. A tool that doesn't say is an Account's. */
    const resolveAnsweredBy = async (...[actionId, input, context]: Parameters<PluginActionsHostExecutor['execute']>) => {
        // Home takes an Event from the computer that saw it; that road signs for the requester itself, or refuses.
        if (AUTOMATION_EVENT_ACTION_IDS_V1.some(id => id === actionId)) return 'computer';
        const [{ getActionContextualDefaults, getActionSpec, isActionAboutSessionV1, resolveActionExecutionPlacementForInput },
            { readsAccountContentV1 }] = await Promise.all([
            import('@happier-dev/protocol/actions/actionSpecs'), import('@happier-dev/protocol/actions/executor/accountReads')]);
        const spec = getActionSpec(actionId);
        const surface = context?.surface ?? 'plugin';
        const placement = resolveActionExecutionPlacementForInput(spec, input, context?.actionCaller, surface);
        const fields = readRecord(input);
        const machineId = fields.machineId ?? readRecord(fields.workspace).machineId;
        const meansOwnSession = fields.sessionId === undefined
            && getActionContextualDefaults(spec, input)?.sessionId === 'current_session';
        const sessionId = meansOwnSession ? context?.defaultSessionId : fields.sessionId;
        // Outside a Session the computer's background Runs answer; it shows each signed person only their own.
        const readsOwnRuns = meansOwnSession && !context?.defaultSessionId && actionId.startsWith('execution.run.')
            && options.machineActionDirectTargetTransport !== undefined
            && readRequesterAccountActionContext(context?.externalActionExecutionAuthorization) !== null;
        const changes = spec.sideEffectClass !== 'read' && spec.sideEffectClass !== 'none';
        const needsAccount = (placement !== 'machine' && placement !== 'session') || Boolean(spec.serverTransport)
            || (changes && spec.changesAccount !== false) || readsAccountContentV1(actionId, input, context ?? {})
            || (machineId !== undefined && machineId !== options.machineId)
            || ((meansOwnSession || isActionAboutSessionV1({ actionId, input, caller: context?.actionCaller, surface }))
                && !readsOwnRuns && (!context?.defaultSessionId || sessionId !== context.defaultSessionId));
        return needsAccount ? 'account' : placement === 'machine' ? 'computer' : 'session';
    };
    const requesterSignInMissing = { ok: false, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable' } as const;
    const refuseBeforeStart = (actionId: ActionId, failure: ActionExecuteFailure): ActionExecuteFailure => ({ ...failure, effectAttempted: false,
        ...(actionId === EXECUTION_RUN_START_ACTION_ID_V1 ? { details: withExecutionRunStartFailureDetails(failure.details, 'noRunCreated') } : {}) });
    /** A commit's name and the hosting sign-in are this computer's owner's, whoever's Happier sign-in is used. */
    const readOwnerNameRefusal = async (...[actionId, input, context]: Parameters<PluginActionsHostExecutor['execute']>) => {
        const [{ writesScmPersonNameV1 }, { isScmHostingCredentialRpcMethod }, { isScmHostingOperationRootActionV1 },
            { readActionAccountChangeRefusalV1 }] = await Promise.all([
            import('@happier-dev/protocol/actions/actionIds'), import('@happier-dev/protocol/actions/scmGitActionSpecs'),
            import('@happier-dev/protocol/actions/scmHostingActionIdsV1'), import('@happier-dev/protocol/actions/executor/accountChangeRefusal')]);
        if (!writesScmPersonNameV1(actionId, input) && !isScmHostingCredentialRpcMethod(actionId)
            && !isScmHostingOperationRootActionV1(actionId)) return null;
        // The Action's own rule has the sentence when it knows who asked; without a name it stays refused all the same.
        return refuseBeforeStart(actionId, readActionAccountChangeRefusalV1(actionId, input, context) ?? requesterSignInMissing);
    };
    /** An encrypted person's own request brings no settings here. Then what their Session has here applies; null once their access ended. */
    const readToolSettings = (requester: SavedSecretOperationContextV1) => {
        try { return requester.readSnapshot(); }
        catch (error) {
            if (!requester.settingsWithheld) throw error;
            return createWithheldRequesterAccountSettings(requester.credentials, 0);
        }
    };
    // One per person's admitted sign-in, not per tool call.
    const requesterPluginActionExecutors = new WeakMap<SavedSecretOperationContextV1, ActionsExecutor>();
    const readRequesterPluginActionExecutor = (requester: SavedSecretOperationContextV1) => {
        const existing = requesterPluginActionExecutors.get(requester);
        if (existing) return existing;
        const created = createCliActionExecutorFromCredentials({
            ...options,
            credentials: requester.credentials,
            readCredentials: async () => await requester.isCurrent() ? requester.credentials : null,
            savedSecretOperationContext: requester,
            serverId: options.serverId ?? configuration.activeServerId,
            serverApiUrl: requester.serverHttpBaseUrl,
            resolveAuthenticatedAccountId: undefined,
            actionsSettingsProvider: createSnapshotActionSettingsProvider(() => {
                const snapshot = readToolSettings(requester);
                if (!snapshot) throw createRequesterSettingsUnavailableError('requester_actions_policy');
                return snapshot;
            }, requester),
        });
        requesterPluginActionExecutors.set(requester, created);
        return created;
    };
    const createPluginActionsHostExecutor = (executor: ActionsExecutor,
        invocation?: Parameters<NonNullable<PluginActionsHostExecutor['bindInvocation']>>): PluginActionsHostExecutor => {
        const bind = (selected: typeof executor) => invocation ? selected.bindInvocation(...invocation) : selected;
        const own = bind(executor);
        return {
            async execute(actionId, input, context) {
                const requester = resolvePluginActionRequester(context);
                if (!requester) return await own.execute(actionId, input, context);
                const ownerNameRefusal = await readOwnerNameRefusal(actionId, input, context);
                if (ownerNameRefusal) return ownerNameRefusal;
                // The computer knows from the admitted call for whom it works; only its own road carries that.
                const answeredBy = await resolveAnsweredBy(actionId, input, context);
                if (answeredBy === 'computer') return await own.execute(actionId, input, context);
                let usable = requester === 'unavailable' ? null : requester;
                let settingsLocked = false;
                let refusal: ActionExecuteFailure = requesterSignInMissing;
                try {
                    // Without their settings nobody knows which tools this person allows.
                    await usable?.prepareSettings?.(context?.signal);
                    if (!usable?.readSnapshot()) usable = null;
                } catch (error) {
                    context?.signal.throwIfAborted();
                    refusal = parseActionExecuteFailure(error) ?? refusal;
                    // An encrypted Account's settings stay locked here; its admission brought the read-only rule Agents follow instead.
                    settingsLocked = readRecord(refusal.failureCause).nativeErrorReason === REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1
                        && Boolean(usable && readToolSettings(usable));
                    if (!settingsLocked) usable = null;
                }
                if (answeredBy === 'session' && (!usable || settingsLocked)) return await own.execute(actionId, input, context);
                if (!usable) return refuseBeforeStart(actionId, refusal);
                // The tool now runs as its requester, so rules that compare the asker with the running Account see one person.
                const accountId = readAccountIdFromToken(usable.credentials.token);
                return await bind(readRequesterPluginActionExecutor(usable))
                    .execute(actionId, input, { ...context, ...(accountId ? { runtimeAccountId: accountId } : {}) });
            },
            readApprovalScope: (...args) => own.readApprovalScope(...args),
            bindInvocation: (...args) => createPluginActionsHostExecutor(executor, args),
        };
    };
    return createPluginActionsHostExecutor(ownExecutor);
}
