import * as React from 'react';

import type { SessionSpawnSourceContextV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnSourceContextV1';

import { hasConnectedServicesBindingsInAgentOptionState } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { BackendNewSessionOptionStateByTargetKey } from '@/utils/sessions/backendNewSessionOptionState';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** Why the form can't say yet which account the earlier Session ran on. */
export type SourceSessionAccountsRead = Readonly<{ status: 'loading' | 'unavailable'; retry: () => void }>;

/**
 * A draft that continues or forks a Session keeps its accounts only on the device where they were chosen. Another
 * device takes them from the earlier Session again, so they aren't swapped for the saved default without a word.
 * Null once the accounts are known, or when the draft starts from no Session.
 */
export function useSourceSessionAccounts(params: Readonly<{
    sourceContext: SessionSpawnSourceContextV1 | null;
    scope: ServerAccountScope | null;
    optionState: BackendNewSessionOptionStateByTargetKey;
    setOptionState: React.Dispatch<React.SetStateAction<BackendNewSessionOptionStateByTargetKey>>;
}>): SourceSessionAccountsRead | null {
    const { scope, setOptionState } = params;
    const sessionId = params.sourceContext?.sourceSessionId ?? null;
    const source = scope && sessionId && !Object.values(params.optionState).some(hasConnectedServicesBindingsInAgentOptionState)
        ? JSON.stringify([scope.serverId, scope.accountId, sessionId]) : null;
    const [settled, setSettled] = React.useState<Readonly<{ source: string; read: boolean }> | null>(null);
    const [attempt, bumpAttempt] = React.useReducer((value: number) => value + 1, 0);
    const retry = React.useCallback(() => { setSettled(null); bumpAttempt(); }, []);
    React.useEffect(() => {
        if (!source || !scope || !sessionId) return;
        const abort = new AbortController();
        fireAndForget((async () => {
            try {
                const { readAuthoringSourceAccounts } = await import('@/sync/ops/actions/authoringSourceSession');
                const accounts = await readAuthoringSourceAccounts(scope, sessionId, abort.signal);
                if (abort.signal.aborted) return;
                for (const [targetKey, options] of Object.entries(accounts)) {
                    setOptionState(current => ({ ...current, [targetKey]: { ...options, ...current[targetKey] } }));
                }
                setSettled({ source, read: true });
            } catch {
                if (!abort.signal.aborted) setSettled({ source, read: false });
            }
        })(), { tag: 'newSession.sourceAccounts' });
        return () => abort.abort();
    }, [attempt, scope?.accountId, scope?.serverId, sessionId, setOptionState, source]);
    const status = !source ? null : settled?.source !== source ? 'loading' : settled.read ? null : 'unavailable';
    return React.useMemo(() => status ? { status, retry } : null, [retry, status]);
}
