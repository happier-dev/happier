import * as React from 'react';
import { MANAGED_SESSION_HOOKS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    ManagedSessionHookActionInputV1Schema,
    ManagedSessionHookResultV1Schema,
    type ManagedSessionHookFailureV1,
    type ManagedSessionHookInventoryRowV1,
} from '@happier-dev/protocol/sessions/external/hookManagementV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { Modal } from '@/modal';
import { alertActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { t } from '@/text';

type FailedAction = Extract<ActionExecuteResult, { ok: false }>;
/** A typed refusal from the Session host, or an Action that did not return a usable list. */
export type SessionHooksReadFailure =
    | Readonly<{ kind: 'host'; diagnostic: ManagedSessionHookFailureV1['diagnostic'] }>
    | Readonly<{ kind: 'action'; result: FailedAction | null }>;

export type SessionHooksState = Readonly<{
    /** The last list the host gave; kept while it is read again. */
    hooks: readonly ManagedSessionHookInventoryRowV1[] | null;
    failure: SessionHooksReadFailure | null;
    pendingHookId: string | null;
}>;

const INITIAL: SessionHooksState = { hooks: null, failure: null, pendingHookId: null };
const READ_FAILED: SessionHooksReadFailure = { kind: 'action', result: null };

/** The row's own name, or the localized name of the Agent's single all-hooks setting. */
export function sessionHookTitle(hook: ManagedSessionHookInventoryRowV1): string {
    return hook.kind === 'all_hooks_setting' ? t('sessionHooks.allHooksSetting') : hook.name;
}

/** What the host says about a row it will not change here; `null` for a row it lets the person switch. */
export function sessionHookReadOnlyFact(hook: ManagedSessionHookInventoryRowV1): string | null {
    switch (hook.readOnlyReason) {
        case 'policy': return t('sessionHooks.readOnlyReason.policy');
        case 'unreadable': return t('sessionHooks.readOnlyReason.unreadable');
        case 'all_hooks_setting': return t('sessionHooks.readOnlyReason.allHooksSetting');
        case 'edit_in_file': return t('sessionHooks.readOnlyReason.editInFile');
        case 'legacy_file': return t('sessionHooks.readOnlyReason.legacyFile');
        case undefined: return hook.policyReadOnly || hook.enabled === null ? t('sessionHooks.readOnly') : null;
    }
}

function describeRefusedChange(code: ManagedSessionHookFailureV1['diagnostic']['code']): string {
    switch (code) {
        case 'permission_denied': return t('sessionHooks.changeRefused');
        case 'hook_not_found': return t('sessionHooks.hookGone');
        case 'unsupported': return t('sessionHooks.unsupported');
        case 'session_unavailable': return t('sessionHooks.notRunning');
        default: return t('sessionHooks.changeFailed');
    }
}

/**
 * The Agent's own hooks in one live Session, through the `session.hooks.manage` Action. The host decides what may
 * change and whether it needs a restart, the shared Action policy decides whether to ask first; this only keeps the
 * host's last answer for the rows that draw it.
 */
export function useSessionHooks(sessionId: string, serverId: string): SessionHooksState & Readonly<{
    ready: boolean;
    read: () => Promise<void>;
    setEnabled: (hook: ManagedSessionHookInventoryRowV1, enabled: boolean) => Promise<void>;
}> {
    const [state, setState] = React.useState(INITIAL);
    const hooksRef = React.useRef(state.hooks);
    hooksRef.current = state.hooks;
    const executorOptions = React.useMemo(() => ({
        presentUserActionConfirmation: async ({ input, context }: Readonly<{ input: unknown; context: Readonly<{ signal?: AbortSignal }> }>) => {
            const signal = context.signal ? { signal: context.signal } : {};
            const request = ManagedSessionHookActionInputV1Schema.safeParse(input).data;
            if (request?.operation !== 'set_enabled') return await Modal.confirm(t('sessionHooks.title'), t('sessionHooks.description'), signal);
            const hook = hooksRef.current?.find(row => row.id === request.hookId);
            const name = hook ? sessionHookTitle(hook) : request.hookId;
            return await Modal.confirm(
                request.enabled ? t('sessionHooks.confirmOn', { hook: name }) : t('sessionHooks.confirmOff', { hook: name }),
                t('sessionHooks.confirmBody'),
                { confirmText: request.enabled ? t('sessionHooks.turnOn') : t('sessionHooks.turnOff'), ...signal },
            );
        },
    }), []);
    const { executeForPresentation, ready } = useMountedActionExecution(serverId, { executorOptions });
    // Only the latest read may answer: a read started before a change must not put the old value back.
    const latestRead = React.useRef(0);
    const changing = React.useRef(false);

    const read = React.useCallback(async () => {
        const current = ++latestRead.current;
        // Trying again with nothing to show is a first load again; rows stay under the line that explains them.
        setState(previous => previous.hooks || !previous.failure ? previous : { ...previous, failure: null });
        let failure: SessionHooksReadFailure | null = READ_FAILED;
        let hooks: SessionHooksState['hooks'] = null;
        try {
            const result = await executeForPresentation(MANAGED_SESSION_HOOKS_ACTION_ID_V1, { sessionId, operation: 'list' });
            if (!result) return;
            if (!result.ok) failure = { kind: 'action', result };
            else {
                const answer = ManagedSessionHookResultV1Schema.safeParse(result.result).data;
                if (answer && !answer.ok) failure = { kind: 'host', diagnostic: answer.diagnostic };
                else if (answer?.operation === 'list') {
                    failure = null;
                    hooks = answer.hooks;
                }
            }
        } catch {
            // The Action never settled: the same failed read, with its Try again.
        }
        if (current !== latestRead.current) return;
        setState(previous => ({ ...previous, failure, hooks: hooks ?? previous.hooks }));
    }, [executeForPresentation, sessionId]);

    const setEnabled = React.useCallback(async (hook: ManagedSessionHookInventoryRowV1, enabled: boolean) => {
        if (changing.current) return;
        changing.current = true;
        latestRead.current += 1;
        setState(previous => ({ ...previous, pendingHookId: hook.id }));
        // Every answer from the host is followed by its list: one switch can change others (a shared all-hooks key).
        let reread = true;
        try {
            const result = await executeForPresentation(MANAGED_SESSION_HOOKS_ACTION_ID_V1, { sessionId, operation: 'set_enabled', hookId: hook.id, enabled });
            if (!result || (!result.ok && isActionApprovalDeclinedErrorCode(result.errorCode))) {
                reread = false;
            } else if (!result.ok) {
                alertActionExecutionFailure(result, { fallbackMessage: t('sessionHooks.changeFailed') });
            } else {
                const answer = ManagedSessionHookResultV1Schema.safeParse(result.result).data;
                if (answer?.ok && answer.operation === 'set_enabled') {
                    setState(previous => ({ ...previous, hooks: previous.hooks?.map(row => row.id === answer.hookId
                        ? { ...row, enabled: answer.enabled, restartRequired: row.restartRequired || answer.restartRequired } : row) ?? null }));
                    announceAccessibilityMessage(joinHappierFacts(sessionHookTitle(hook), answer.enabled ? t('common.on') : t('common.off'),
                        answer.restartRequired ? t('sessionHooks.restartToApply') : null));
                } else {
                    const code = answer && !answer.ok ? answer.diagnostic.code : 'outcome_unknown';
                    if (code !== 'canceled') alertActionFailure({ reason: describeRefusedChange(code), code });
                }
            }
        } catch {
            alertActionFailure({ reason: t('sessionHooks.changeFailed'), code: null });
        } finally {
            changing.current = false;
            setState(previous => ({ ...previous, pendingHookId: null }));
        }
        // What the Agent's hooks are now is the host's to say, whether it made the change or refused it.
        if (reread) await read();
    }, [executeForPresentation, read, sessionId]);

    return { ...state, ready, read, setEnabled };
}
