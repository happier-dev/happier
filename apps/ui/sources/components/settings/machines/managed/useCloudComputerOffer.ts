import * as React from 'react';

import { fetchCloudComputerOffer, type CloudComputerOffer } from '@/sync/api/machines/cloudComputerOfferApi';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

/** `failed`: the read failed and there is no earlier answer to show instead. */
type State = Readonly<{ offer: CloudComputerOffer | null; loading: boolean; failed: boolean; readFailed: boolean; retry: () => void }>;

/** Each Account's last answer from its Home, so a surface that opens again stands at once and is read again behind it. */
const lastAnswers = new Map<string, CloudComputerOffer>();

/**
 * One read of the Home's cloud computer offer for as long as the surface that shows it is open; `readAgainOn` reads it
 * again and keeps the last answer meanwhile. The start itself decides again.
 */
export function useCloudComputerOffer(binding: ServerCredentialAccountScopeBinding | null, options: Readonly<{ enabled?: boolean; readAgainOn?: unknown }> = {}): State {
    const enabled = options.enabled !== false;
    const [settled, setSettled] = React.useState<Readonly<{ binding: ServerCredentialAccountScopeBinding; failed: boolean }> | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const retry = React.useCallback(() => { setSettled(null); setAttempt(count => count + 1); }, []);
    React.useEffect(() => {
        if (!enabled || !binding?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        const settle = (offer: CloudComputerOffer | null) => {
            if (controller.signal.aborted || !binding.isCurrent()) return;
            if (offer) lastAnswers.set(serverAccountScopeKeySuffix(binding.scope), offer);
            setSettled({ binding, failed: offer === null });
        };
        void fetchCloudComputerOffer(binding.scope, controller.signal).then(settle, () => settle(null));
        return () => { controller.abort(); retirement.dispose(); };
    }, [binding, enabled, options.readAgainOn, attempt]);
    const currentBinding = enabled && binding?.isCurrent() ? binding : null;
    const offer = currentBinding ? lastAnswers.get(serverAccountScopeKeySuffix(currentBinding.scope)) ?? null : null;
    const currentRead = settled?.binding === currentBinding ? settled : null;
    const readFailed = currentRead?.failed === true;
    return { offer, loading: currentBinding !== null && offer === null && currentRead === null, failed: offer === null && readFailed, readFailed, retry };
}
