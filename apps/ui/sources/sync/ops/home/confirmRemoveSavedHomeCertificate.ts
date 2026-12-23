import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { t } from '@/text';

export async function confirmRemoveSavedHomeCertificate(address: string, signal?: AbortSignal): Promise<boolean> {
    const { Modal } = await import('@/modal');
    const origin = resolveHomeClientCertificateOrigin(address);
    const host = origin ? new URL(origin).host : address;
    return Modal.confirm(
        t('homesJourneys.certificate.removeTitle'),
        t('homesJourneys.certificate.removeBody', { host }),
        { confirmText: t('homesJourneys.certificate.remove'), destructive: true, ...(signal ? { signal } : {}) },
    );
}
