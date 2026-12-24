import { resolveHomeCertificateRemedy } from '@/components/serverReachability/remediation/providers/homeCertificateReachabilityRemediation';
import { isManagedHomeClientCertificateLocked, resolveHomeClientCertificateControlNative } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import type { HomeClientCertificateRepair } from '@/sync/runtime/homeClientCertificates/types';
import { t } from '@/text';

export function canPickHomeCertificateForRepair({ address, failure }: HomeClientCertificateRepair): boolean {
    if (!resolveHomeClientCertificateControlNative() || isManagedHomeClientCertificateLocked(address)) return false;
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
    if (!repair || !canPickHomeCertificateForRepair(repair)) return undefined;
    return {
        testID,
        label: resolveHomeCertificateRemedy(repair.failure, 'native')?.action === 'replace_certificate'
            ? t('homesJourneys.certificate.replace') : t('homesJourneys.certificate.use'),
        async onPress() {
            const { presentHomeCertificateChoice } = await import('./HomeAddressDecisionQuestion');
            const attempt = await presentHomeCertificateChoice(repair);
            if (attempt) await repair.retryWithCertificate(attempt);
        },
    };
}
