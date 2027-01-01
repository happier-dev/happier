import * as React from 'react';
import type { SharedChartCheckConsentMutationV1, SharedChartCheckConsentV1 } from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import type { AutomationTriggerReferenceV1 } from '@happier-dev/protocol/automations/automationTriggerIdentity';

import { useScopedSharingRead } from '@/components/sharing/sharePrincipalNames';
import { readSharedChartCheckConsent, updateSharedChartCheckConsent, type SharedChartCheckConsentOutcome } from '@/sync/api/automations/apiAutomations';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { t } from '@/text';

export type SharedCheckProblem = Extract<SharedChartCheckConsentOutcome, { ok: false }>['error'] | 'failed';

const PROBLEMS = {
    check_not_found: 'sharedChecks.checkGone',
    request_not_found: 'sharedChecks.requestGone',
    notice_not_delivered: 'sharedChecks.notDelivered',
    present_user_required: 'sharedChecks.needsPerson',
    failed: 'sharedChecks.failed',
} as const satisfies Record<SharedCheckProblem, string>;

export const sharedCheckProblemText = (problem: SharedCheckProblem): string => t(PROBLEMS[problem]);

/** Asks, answers, stops or removes, one at a time. What the Home refused stays readable until the next try. */
export function useSharedCheckChange(checkRef: AutomationTriggerReferenceV1, scope: ServerAccountScope | null,
    onOutcome?: (outcome: SharedChartCheckConsentOutcome) => void) {
    // Which press is under way, so that only its own button turns.
    const [pending, setPending] = React.useState<string | null>(null);
    const [problem, setProblem] = React.useState<SharedCheckProblem | null>(null);
    const running = React.useRef(false);
    const change = async (press: string, mutation: SharedChartCheckConsentMutationV1): Promise<SharedChartCheckConsentOutcome | null> => {
        if (!scope || running.current) return null;
        running.current = true;
        setPending(press);
        setProblem(null);
        try {
            const account = await captureActionAccountTransport(scope);
            try {
                const outcome = await updateSharedChartCheckConsent(account.credentials, checkRef, mutation, { ...account, serverId: scope.serverId });
                if (!outcome.ok) setProblem(outcome.error);
                onOutcome?.(outcome);
                return outcome;
            } finally {
                account.dispose();
            }
        } catch {
            setProblem('failed');
            return null;
        } finally {
            running.current = false;
            setPending(null);
        }
    };
    return { change, pending, problem };
}

/** Who a check on a shared chart tells, as this Account may see it. `news` changes when the Inbox heard something about it. */
export function useSharedCheckConsent(checkRef: AutomationTriggerReferenceV1, scope: ServerAccountScope | null, news = '') {
    const reading = useScopedSharingRead(scope ? JSON.stringify([checkRef.automationId, checkRef.triggerId, scope.accountId, news]) : null, scope?.serverId ?? null,
        async (readScope, signal) => {
            const account = await captureActionAccountTransport(readScope, signal);
            try {
                return await readSharedChartCheckConsent(account.credentials, checkRef, { ...account, serverId: readScope.serverId }, signal);
            } finally {
                account.dispose();
            }
        });
    // The newest of what was read and what a change answered; it stands while it is read again.
    const [known, setKnown] = React.useState<SharedChartCheckConsentOutcome | null>(null);
    React.useEffect(() => { if (reading.value) setKnown(reading.value); }, [reading.value]);
    const { retry } = reading;
    const change = useSharedCheckChange(checkRef, scope, outcome => {
        if (outcome.ok || outcome.error === 'check_not_found') setKnown(outcome);
        else if (outcome.error === 'request_not_found') retry();
    });
    const outcome = known ?? reading.value;
    const consent: SharedChartCheckConsentV1 | null = outcome?.ok ? outcome.consent : null;
    return { ...change, consent, gone: outcome !== null && !outcome.ok && outcome.error === 'check_not_found',
        failed: outcome === null && reading.failure !== null, retry };
}
