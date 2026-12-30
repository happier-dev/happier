import * as React from 'react';

import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { SuiteRead } from './suiteStartingStateSources';

export type SuiteReadState<T> = Readonly<{ value: T | null; error: string | null; retry: () => void }>;

/** One read of an open picker. A picker that closes stops its read; opened again it asks again and keeps the last answer meanwhile. */
export function useSuiteRead<T>(read: SuiteRead<T> | null, enabled = true): SuiteReadState<T> {
    const [state, setState] = React.useState<Readonly<{ read: SuiteRead<T>; value: T | null; error: string | null }> | null>(null);
    const [attempt, retry] = React.useReducer((count: number) => count + 1, 0);
    React.useEffect(() => {
        if (!read || !enabled) return;
        const controller = new AbortController();
        setState(previous => previous?.read === read && previous.error === null ? previous : { read, value: null, error: null });
        read(controller.signal).then(value => {
            if (!controller.signal.aborted) setState({ read, value, error: null });
        }, (error: unknown) => {
            if (!controller.signal.aborted) setState({ read, value: null, error: resolveActionExecutionErrorMessage(error, t('common.requestFailed')) });
        });
        return () => controller.abort();
    }, [attempt, enabled, read]);
    const current = state !== null && state.read === read ? state : null;
    return { value: current?.value ?? null, error: current?.error ?? null, retry };
}
