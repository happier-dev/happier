import * as React from 'react';
import { getUsageQueryKey, normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { USAGE_HISTORY_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';
import type { UsageHistoryReadInput, UsageHistoryReadState } from '@happier-dev/protocol/usage/usageSessionEvidence';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getUiUsageHistoryState, subscribeUiUsageHistory, type UsageQueryAccountContext } from '@/sync/api/account/usageQueryResource';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { UsageWidgetQueryIdentity } from './useUsageWidgetResource';

export type UsageHistoryModel = Readonly<{
    state: UsageHistoryReadState | null;
    notRead: number;
    readNow(invocation?: CurrentUiContextCommandInvocation): Promise<ActionExecuteResult>;
    cancel(invocation?: CurrentUiContextCommandInvocation): Promise<ActionExecuteResult>;
}>;

/** Passive progress subscription; only the shared Action can admit or cancel a read. */
export function useUsageHistory(input: Readonly<{
    accountContext: UsageQueryAccountContext | null;
    query: UsageWidgetQueryIdentity | null;
    active?: boolean;
}>): UsageHistoryModel {
    const presented = useLayoutPresentationActive() && input.active !== false;
    const lifetime = input.accountContext?.accountLifetime;
    const [pageRead, setPageRead] = React.useState<{
        lifetime: UsageQueryAccountContext['accountLifetime'];
        query: ReturnType<typeof normalizeUsageQuery>;
    } | null>(null);
    const retainedQuery = pageRead && pageRead.lifetime === lifetime ? pageRead.query : null;
    const context = lifetime?.isCurrent() && (retainedQuery
        || input.query && areServerAccountScopesEqual(input.query.authority, lifetime.scope)) ? input.accountContext : null;
    const key = input.query ? getUsageQueryKey(input.query.query) : null;
    const shownQuery = React.useMemo(() => input.query ? normalizeUsageQuery(input.query.query) : null, [key]);
    const query = retainedQuery ?? shownQuery;
    // Widget registration may briefly remove the selected query during a view switch.
    // The admitted read belongs to the presented Account page until that page leaves.
    const execution = useMountedActionExecution(presented ? lifetime?.scope : null);
    const subscribe = React.useCallback((listener: () => void) => context && query && presented
        ? subscribeUiUsageHistory(context, query, listener) : () => {}, [context, query, presented]);
    const getSnapshot = React.useCallback(() => context && query && context.accountLifetime.isCurrent()
        ? getUiUsageHistoryState(context, query) : null, [context, query]);
    const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const invoke = React.useCallback((operation: UsageHistoryReadInput['operation'], invocation?: CurrentUiContextCommandInvocation): Promise<ActionExecuteResult> => {
        if (!context || !query) return Promise.resolve({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
        return invocation
            // Read now is replaced by Cancel as work starts. The admitted child belongs to the page and its caller.
            ? invocation.executeWithMountedLifetime(execution, USAGE_HISTORY_ACTION_IDS.read, { query, operation })
            : execution.execute(USAGE_HISTORY_ACTION_IDS.read, { query, operation });
    }, [context, query, execution.execute, execution.executeForCaller, execution.binding]);
    const readNow = React.useCallback(async (invocation?: CurrentUiContextCommandInvocation) => {
        if (!context || !query) return invoke('read', invocation);
        const read = { lifetime: context.accountLifetime, query };
        setPageRead(read);
        try {
            return await invoke('read', invocation);
        } finally {
            setPageRead(current => current === read ? null : current);
        }
    }, [context, query, invoke]);
    const cancel = React.useCallback((invocation?: CurrentUiContextCommandInvocation) => invoke('cancel', invocation), [invoke]);
    return React.useMemo(() => ({ state, notRead: state?.progress.notRead ?? 0, readNow, cancel }), [state, readNow, cancel]);
}
