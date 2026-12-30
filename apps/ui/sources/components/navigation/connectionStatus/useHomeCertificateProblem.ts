import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { AuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import { createHomeCertificateRepairAction } from '@/components/homes/add/homeCertificateRepairAction';
import { canRetryHomeCertificateFailure, describeHomeCertificateChangeFailure, describeHomeCertificateProblem } from '@/components/homes/add/homeClientCertificatePresentation';
import { resolveHomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { useHomeClientCertificate } from '@/hooks/home/useHomeClientCertificate';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { cancelHomeClientCertificateAttempt } from '@/sync/runtime/homeClientCertificates/runtime';
import { readHomeClientCertificateFailureCode, type HomeCertificateChangeFailure } from '@/sync/runtime/homeClientCertificates/types';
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
    return useHomeCertificateProblem(profile, scoped ? certificateFailure?.failure.code : null, onRepaired);
}

/**
 * Why a saved Home's gateway turned this device away, when its certificate is the cause: the words the address step
 * uses, and choosing another certificate where this device keeps them. A browser or a managed device keeps its own.
 */
export function useHomeCertificateProblem(
    profile: ServerProfile | null,
    reason: string | null | undefined,
    onRepaired: () => void,
    lifetime: 'reason' | 'home' | 'saved' = 'reason',
    observedAddress?: string,
) {
    const originalFailure = readHomeClientCertificateFailureCode(reason ?? undefined);
    const address = profile ? observedAddress ?? resolveHomeConnectionAddress(profile) : '';
    const profileId = profile?.id;
    const target = useMemo(() => ({ address, profileId }), [address, profileId]);
    // The failure reason scopes trial copy. In the applied Home, background probes describe the saved certificate.
    const messageReason = lifetime === 'reason' ? reason : undefined;
    const messageTarget = useMemo(() => ({ target, reason: messageReason }), [target, messageReason]);
    const [repair, setRepair] = useState<{
        messageTarget: typeof messageTarget;
        checking: boolean;
        failure: HomeCertificateChangeFailure | null;
    } | null>(null);
    const activeTarget = useRef<typeof target | null>(null);
    const trialController = useRef<AbortController | null>(null);
    useLayoutEffect(() => {
        activeTarget.current = target;
        return () => {
            activeTarget.current = null;
            trialController.current?.abort();
            trialController.current = null;
        };
    }, [target]);
    const saved = lifetime === 'saved';
    const transientFailure = repair?.messageTarget === messageTarget ? repair.failure : null;
    const transientProblem = readHomeClientCertificateFailureCode(transientFailure?.code) ?? originalFailure;
    const repairAddress = transientProblem || saved ? address : '';
    const certificate = useHomeClientCertificate({
        address: repairAddress, targetProfileId: profileId, mode: 'saved', enabled: repairAddress !== '', observeBinding: false,
    });
    if (saved && !originalFailure) return null;
    const { availability, locked } = certificate;
    const trialFailure = saved ? certificate.failure : transientFailure;
    const checking = saved ? certificate.phase !== 'idle' : repair?.messageTarget.target === target && repair.checking;
    const failure = saved ? readHomeClientCertificateFailureCode(trialFailure?.code) ?? originalFailure : transientProblem;
    const remedy = resolveHomeCertificateRemedy(failure, availability, locked);
    const problem = describeHomeCertificateProblem(remedy);
    const trialCopy = trialFailure ? describeHomeCertificateChangeFailure(trialFailure, profile?.name || address, locked) : null;
    if (!failure || (!trialCopy && !problem && remedy?.action !== 'choose_certificate')) return null;
    return {
        hasTrialFailure: trialFailure !== null,
        checking,
        retry() {
            trialController.current?.abort();
            setRepair(null);
            onRepaired();
        },
        retryAlongsideRepair: canRetryHomeCertificateFailure(failure.code),
        title: checking ? t('homesJourneys.certificate.checking')
            : trialCopy?.title ?? problem?.title ?? t('welcome.homeUnreachableTitle', { home: address }),
        body: checking ? '' : trialCopy?.body ?? problem?.body ?? t('homesJourneys.homeUnreachable'),
        action: saved ? (remedy?.action === 'choose_certificate' || remedy?.action === 'replace_certificate') ? {
            testID: 'home-unreachable-certificate',
            label: remedy.action === 'replace_certificate' ? t('homesJourneys.certificate.replace') : t('homesJourneys.certificate.use'),
            async onPress() {
                if (await certificate.choose() === 'selected') onRepaired();
            },
        } : undefined : problem?.action === null ? undefined : createHomeCertificateRepairAction({
            address, failure,
            async retryWithCertificate(attempt) {
                let controller: AbortController | undefined;
                let result: HomeCertificateChangeFailure | null | undefined;
                try {
                    if (activeTarget.current !== target) return;
                    trialController.current?.abort();
                    controller = new AbortController();
                    trialController.current = controller;
                    setRepair({ messageTarget, checking: true, failure: null });
                    const { executeSavedHomeCertificateChange } = await import('@/sync/ops/home/executeSavedHomeCertificateChange');
                    result = await executeSavedHomeCertificateChange({
                        address, operation: 'replace', attempt,
                        ...(observedAddress ? { targetProfileId: profileId } : {}),
                    }, controller.signal);
                } catch {
                    if (!controller?.signal.aborted) {
                        console.warn('[home-auth] Could not check the chosen certificate');
                        result = { code: 'server_unreachable' };
                    }
                } finally {
                    if (result !== null) await cancelHomeClientCertificateAttempt(address, attempt).catch(() => {
                        console.warn('[home-auth] Could not release the rejected certificate choice');
                    });
                }
                if (!controller || controller.signal.aborted) return;
                setRepair({ messageTarget, checking: false, failure: result ?? null });
                if (result === null) onRepaired();
            },
        }, 'home-unreachable-certificate'),
    };
}
