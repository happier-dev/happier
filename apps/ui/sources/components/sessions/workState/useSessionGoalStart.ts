import * as React from 'react';

import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { SessionGoalStanding, useSessionGoalStanding } from './useSessionGoalStanding';

/** Start now and Continue, as the Goal control and the empty conversation press them: the saved goal, one message. */
export function useSessionGoalStart(params: Readonly<{
    standing: SessionGoalStanding;
    start: ReturnType<typeof useSessionGoalStanding>['start'];
    onStarted?: () => void;
}>): Readonly<{ run: () => void; starting: boolean; error: string | null }> {
    const { standing, start, onStarted } = params;
    const [starting, setStarting] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const continues = standing.kind === 'stopped';
    const run = React.useCallback(() => {
        setStarting(true);
        setError(null);
        void start(t(continues ? 'goalControl.standing.continueMessage' : 'goalControl.standing.startMessage'))
            .then((result) => {
                if (result?.ok) onStarted?.();
                else if (result) setError(resolveActionExecutionErrorMessage(result, t('errors.unknownError')));
            }, () => setError(t('errors.unknownError')))
            .finally(() => setStarting(false));
    }, [continues, onStarted, start]);
    return { run, starting, error };
}
