import type { HomeAdmissionFailure } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';
import { readHomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';
import { HOME_IDENTITY_MISMATCH_AUTH_CODE } from '@/auth/flows/authenticationFailure';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

type HomeAdmissionFailureCopy = Readonly<{
    title: string;
    reason?: string;
    diagnosticCode: string;
    diagnosticDetail?: string;
    /** The guide for updating a component this app can't update itself. */
    updateGuide?: Readonly<{ testID: string; label: string; onPress: () => void }>;
}>;

/**
 * What a Home that could not be opened says, from its typed verdict: the cold restore's recovery card and a flow that
 * opens another Home read the same words. `home` is the Home's label, `place` its name in a sentence (else its host).
 */
export function resolveHomeAdmissionFailureCopy(
    verdict: HomeAdmissionFailure,
    names: Readonly<{ home: string; place: string; failedTitle?: string }>,
): HomeAdmissionFailureCopy {
    switch (verdict.kind) {
        case 'auth_failed':
            if (verdict.code === 'account_mode_downgrade_unverified') {
                return { title: t('server.homes.accountModeDowngradeUnverifiedTitle'),
                    reason: t('server.homes.accountModeDowngradeUnverifiedDescription'), diagnosticCode: verdict.code };
            }
            return { title: t('server.homes.signInAgainTitle', { name: names.home }),
                reason: t('server.homes.signInAgainDescription'), diagnosticCode: verdict.code };
        case 'update_required': {
            const requirement = verdict.requirement;
            const component = 'component' in requirement ? requirement.component : 'client';
            const copy = { title: t('updates.summary.required'),
                diagnosticCode: 'error' in requirement ? requirement.error : requirement.kind };
            if (component === 'client') return copy;
            const guide = component === 'server' ? 'server--self-host-updates' : 'cli-updates-binary-vs-npm';
            return { ...copy, diagnosticDetail: component, updateGuide: {
                testID: 'home-admission-update', label: t('updates.action.openUpdates'),
                // The external-link Action runs on this client before the Home admits the Account.
                onPress: () => requestOpenExternalUrl('https://docs.happier.dev/releases/updates#' + guide) } };
        }
        case 'offline':
        case 'unavailable':
        case 'transient':
            return { title: t('sidebarFooter.homeUnreachableTitle', { home: names.place }), diagnosticCode: verdict.code };
        case 'failed':
            return { title: names.failedTitle ?? t('homeAdd.homeOpenFailedTitle', { home: names.place }), diagnosticCode: verdict.code };
        case 'fail_closed':
        case 'refused': {
            const certificate = readHomeClientCertificateFailureCode(verdict.code);
            const certificateCopy = certificate && describeHomeCertificateFailure(certificate.code);
            if (certificateCopy) {
                return { title: certificateCopy.title, reason: certificateCopy.body, diagnosticCode: verdict.code };
            }
            if (verdict.code === 'encryption-material-unavailable') {
                return { title: t('connectionStatus.summary.unavailable'),
                    reason: t('automations.detail.runDetail.materialUnavailable'), diagnosticCode: verdict.code };
            }
            return { title: t('connectionStatus.summary.unavailable'), diagnosticCode: verdict.code,
                ...(verdict.code === HOME_IDENTITY_MISMATCH_AUTH_CODE
                    ? { reason: t('errors.homeIdentityMismatch', { home: names.home }) } : {}) };
        }
    }
}
