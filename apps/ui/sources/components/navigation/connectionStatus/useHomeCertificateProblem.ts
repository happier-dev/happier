import { useState } from 'react';

import type { AuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import { createHomeCertificateRepairAction } from '@/components/homes/add/homeCertificateRepairAction';
import { canRetryHomeCertificateFailure, describeHomeCertificateProblem } from '@/components/homes/add/homeClientCertificatePresentation';
import { resolveHomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { useHomeClientCertificate } from '@/hooks/home/useHomeClientCertificate';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { cancelHomeClientCertificateAttempt } from '@/sync/runtime/homeClientCertificates/runtime';
import { readHomeClientCertificateFailureCode, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { t } from '@/text';

/** Offer repair only at the saved gateway that produced the current entry failure. */
export function useHomeEntryCertificateProblem(
    profile: ServerProfile | null,
    certificateFailure: AuthEntryOptions['certificateFailure'],
    onRepaired: () => void,
) {
    const target = certificateFailure?.repairTarget;
    const observedAddress = target ? createServerUrlComparableKey(target.address) : '';
    const scoped = profile && target?.profileId === profile.id && observedAddress
        && createServerUrlComparableKey(resolveHomeConnectionAddress(profile)) === observedAddress;
    return useHomeCertificateProblem(scoped ? profile : null, scoped ? certificateFailure?.failure.code : null, onRepaired);
}

/**
 * Why a saved Home's gateway turned this device away, when its certificate is the cause: the words the address step
 * uses, and choosing another certificate where this device keeps them. A browser or a managed device keeps its own.
 */
export function useHomeCertificateProblem(profile: ServerProfile | null, reason: string | null | undefined, onRepaired: () => void) {
    const originalFailure = readHomeClientCertificateFailureCode(reason ?? undefined);
    const address = originalFailure && profile ? resolveHomeConnectionAddress(profile) : '';
    const profileId = profile?.id;
    const [repair, setRepair] = useState(() => ({
        target: { address, profileId, reason },
        failure: null as HomeClientCertificateFailure | null,
    }));
    const { target } = repair;
    const sameTarget = target.address === address && target.profileId === profileId && target.reason === reason;
    if (!sameTarget) setRepair({ target: { address, profileId, reason }, failure: null });
    const failure = (sameTarget ? repair.failure : null) ?? originalFailure;
    const { availability, locked } = useHomeClientCertificate({ address, mode: 'saved', enabled: address !== '', observeBinding: false });
    const remedy = resolveHomeCertificateRemedy(failure, availability, locked);
    const problem = describeHomeCertificateProblem(remedy);
    if (!failure || (!problem && remedy?.action !== 'choose_certificate')) return null;
    return {
        retryAlongsideRepair: canRetryHomeCertificateFailure(failure.code),
        title: problem?.title ?? t('welcome.homeUnreachableTitle', { home: address }),
        body: problem?.body ?? t('homesJourneys.homeUnreachable'),
        action: problem?.action === null ? undefined : createHomeCertificateRepairAction({
            address, failure,
            async retryWithCertificate(attempt) {
                let result: HomeClientCertificateFailure | null | undefined;
                try {
                    const { executeSavedHomeCertificateChange } = await import('@/sync/ops/home/executeSavedHomeCertificateChange');
                    result = await executeSavedHomeCertificateChange({ address, operation: 'replace', attempt });
                    setRepair(current => current.target === target ? { target, failure: result ?? null } : current);
                } finally {
                    if (result !== null) await cancelHomeClientCertificateAttempt(address, attempt).catch(() => {
                        console.warn('[home-auth] Could not release the rejected certificate choice');
                    });
                }
                if (result === null) onRepaired();
            },
        }, 'home-unreachable-certificate'),
    };
}
