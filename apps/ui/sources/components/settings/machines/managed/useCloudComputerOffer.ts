import * as React from 'react';

import { fetchCloudComputerOffer, type CloudComputerOffer } from '@/sync/api/machines/cloudComputerOfferApi';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

/** `failed`: the read failed and there is no earlier answer to show instead. */
type State = Readonly<{ offer: CloudComputerOffer | null; loading: boolean; failed: boolean; retry: () => void }>;

/** Each Account's last answer from its Home, so a surface that opens again stands at once and is read again behind it. */
const lastAnswers = new Map<string, CloudComputerOffer>();

/**
 * One read of the Home's cloud computer offer for as long as the surface that shows it is open; `readAgainOn` reads it
 * again and keeps the last answer meanwhile. The start itself decides again.
 */
export function useCloudComputerOffer(binding: ServerCredentialAccountScopeBinding | null, options: Readonly<{ enabled?: boolean; readAgainOn?: unknown }> = {}): State {
    const enabled = options.enabled !== false;
    const [settled, setSettled] = React.useState<ServerCredentialAccountScopeBinding | null>(null);
    // A new answer is drawn even when the surface already stands on the last one.
    const [, setAnswered] = React.useState(0);
    const [attempt, setAttempt] = React.useState(0);
    const retry = React.useCallback(() => { setSettled(null); setAttempt(count => count + 1); }, []);
    React.useEffect(() => {
        if (!enabled || !binding?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        const settle = (offer: CloudComputerOffer | null) => {
            if (controller.signal.aborted || !binding.isCurrent()) return;
            if (offer) lastAnswers.set(serverAccountScopeKeySuffix(binding.scope), offer);
            setSettled(binding);
            setAnswered(count => count + 1);
        };
        void fetchCloudComputerOffer(binding.scope, controller.signal).then(settle, () => settle(null));
        return () => { controller.abort(); retirement.dispose(); };
    }, [binding, enabled, options.readAgainOn, attempt]);
    const offer = enabled && binding?.isCurrent() ? lastAnswers.get(serverAccountScopeKeySuffix(binding.scope)) ?? null : null;
    const waiting = enabled && binding?.isCurrent() === true && offer === null;
    return { offer, loading: waiting && settled !== binding, failed: waiting && settled === binding, retry };
}
