import * as React from 'react';

import type { CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { fetchCloudComputerOffer, fetchWorkflowCloudComputerOffer, type CloudComputerOffer } from '@/sync/api/machines/cloudComputerOfferApi';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

/** `failed`: the read failed and there is no earlier answer to show instead. */
type State<Offer> = Readonly<{ offer: Offer | null; loading: boolean; readPending: boolean; failed: boolean; readFailed: boolean; retry: () => void }>;

/** Each Account's last answer from its Home, so a surface that opens again stands at once and is read again behind it. */
const lastAnswers = new Map<string, CloudComputerOffer>();
const lastScheduleAnswers = new Map<string, CloudComputerOfferV1>();

type Options = Readonly<{ enabled?: boolean; readAgainOn?: unknown; existingManagedId?: string }>;

/**
 * One read of the Home's cloud computer offer for as long as the surface that shows it is open; `readAgainOn` reads it
 * again and keeps the last answer meanwhile. The start itself decides again.
 */
export function useCloudComputerOffer(binding: ServerCredentialAccountScopeBinding | null, options: Options = {}): State<CloudComputerOffer> {
    return useBoundOffer(binding, options, fetchCloudComputerOffer, lastAnswers);
}

export function useWorkflowCloudComputerOffer(binding: ServerCredentialAccountScopeBinding | null): State<CloudComputerOfferV1> {
    return useBoundOffer(binding, {}, fetchWorkflowCloudComputerOffer, lastScheduleAnswers);
}

function useBoundOffer<Offer>(
    binding: ServerCredentialAccountScopeBinding | null,
    options: Options,
    fetchOffer: (scope: ServerAccountScope, signal: AbortSignal, existingManagedId?: string) => Promise<Offer>,
    answers: Map<string, Offer>,
): State<Offer> {
    const enabled = options.enabled !== false;
    const { existingManagedId, readAgainOn } = options;
    const currentBinding = enabled && binding?.isCurrent() ? binding : null;
    const cacheKey = currentBinding ? JSON.stringify([serverAccountScopeKeySuffix(currentBinding.scope), existingManagedId]) : null;
    const [attempt, setAttempt] = React.useState(0);
    // Each effect run owns its answer, even when the trigger returns to an earlier value.
    const read = React.useMemo(() => currentBinding && cacheKey !== null
        ? { binding: currentBinding, cacheKey, existingManagedId, readAgainOn, attempt } : null,
    [currentBinding, cacheKey, existingManagedId, readAgainOn, attempt]);
    const [settled, setSettled] = React.useState<Readonly<{ read: NonNullable<typeof read>; failed: boolean }> | null>(null);
    const retry = React.useCallback(() => setAttempt(count => count + 1), []);
    React.useEffect(() => {
        if (!read) return;
        const { binding, cacheKey, existingManagedId } = read;
        if (!binding.isCurrent()) return;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        const settle = (offer: Offer | null) => {
            if (controller.signal.aborted || !binding.isCurrent()) return;
            if (offer !== null) answers.set(cacheKey, offer);
            setSettled({ read, failed: offer === null });
        };
        void fetchOffer(binding.scope, controller.signal, existingManagedId).then(settle, () => settle(null));
        return () => { controller.abort(); retirement.dispose(); };
    }, [answers, fetchOffer, read]);
    const offer = cacheKey === null ? null : answers.get(cacheKey) ?? null;
    const currentRead = settled?.read === read ? settled : null;
    const readFailed = currentRead?.failed === true;
    const readPending = currentBinding !== null && currentRead === null;
    return { offer, loading: offer === null && readPending, readPending, failed: offer === null && readFailed, readFailed, retry };
}
