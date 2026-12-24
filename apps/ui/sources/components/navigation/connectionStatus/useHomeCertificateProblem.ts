import { createHomeCertificateRepairAction } from '@/components/homes/add/homeCertificateRepairAction';
import { describeHomeCertificateProblem } from '@/components/homes/add/homeClientCertificatePresentation';
import { resolveHomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { useHomeClientCertificate } from '@/hooks/home/useHomeClientCertificate';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { readHomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';

/**
 * Why a saved Home's gateway turned this device away, when its certificate is the cause: the words the address step
 * uses, and choosing another certificate where this device keeps them. A browser or a managed device keeps its own.
 */
export function useHomeCertificateProblem(profile: ServerProfile | null, reason: string | null | undefined, onRepaired: () => void) {
    const failure = readHomeClientCertificateFailureCode(reason ?? undefined);
    const address = failure && profile ? resolveHomeConnectionAddress(profile) : '';
    const { availability, locked } = useHomeClientCertificate({ address, mode: 'saved', enabled: address !== '', observeBinding: false });
    const problem = describeHomeCertificateProblem(resolveHomeCertificateRemedy(failure, availability, locked));
    if (!failure || !problem) return null;
    return {
        title: problem.title,
        body: problem.body,
        action: problem.action === null ? undefined : createHomeCertificateRepairAction({
            address, failure,
            async retryWithCertificate(attempt) {
                const { executeSavedHomeCertificateChange } = await import('@/sync/ops/home/executeSavedHomeCertificateChange');
                if (await executeSavedHomeCertificateChange({ address, operation: 'replace', attempt }) === null) onRepaired();
            },
        }, 'home-unreachable-certificate'),
    };
}
