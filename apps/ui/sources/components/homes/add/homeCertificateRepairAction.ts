import { resolveHomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { supportsHomeClientCertificateTransport } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import type { HomeClientCertificateRepair } from '@/sync/runtime/homeClientCertificates/types';
import { t } from '@/text';

export function canPickHomeCertificateForRepair(failure: HomeClientCertificateRepair['failure']): boolean {
    if (!supportsHomeClientCertificateTransport) return false;
    const remedy = resolveHomeCertificateRemedy(failure, 'native');
    return remedy?.action === 'choose_certificate' || remedy?.action === 'replace_certificate';
}

export function createHomeCertificateRepairAction(
    repair: (HomeClientCertificateRepair & Readonly<{
        signal?: AbortSignal;
        retryWithCertificate: (attempt: HomeCertificateAttempt) => void | Promise<void>;
    }>) | null | undefined,
    testID: string,
) {
    if (!repair || !canPickHomeCertificateForRepair(repair.failure)) return undefined;
    return {
        testID,
        label: t('homesJourneys.certificate.use'),
        async onPress() {
            const { presentHomeCertificateChoice } = await import('./HomeAddressDecisionQuestion');
            const attempt = await presentHomeCertificateChoice(repair);
            if (attempt) await repair.retryWithCertificate(attempt);
        },
    };
}
