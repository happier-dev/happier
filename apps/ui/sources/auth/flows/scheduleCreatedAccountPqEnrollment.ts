
import { AccountPqModuleLoadError } from '@happier-dev/protocol/crypto/accountPqModuleLoadError';

import { whenLaunchUsable } from '@/boot/launchCurtain';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';

import type { CreatedAccountHome } from './enrollCreatedAccountPq';

type EnrollmentTransport = Pick<CreatedAccountHome, 'runtimeOrigin' | 'homeCarrier'>;
const ENROLLMENT_NOTICE_KEY = 'auth.createdAccountPqEnrollment';
const inFlightEnrollments = new Map<string, Promise<void>>();

export function scheduleCreatedAccountPqEnrollment(
    home: CreatedAccountHome,
    token: string,
    acquireTransport?: () => Promise<Readonly<{ transport: EnrollmentTransport; close: () => Promise<void> }>>,
): void {
    const key = JSON.stringify([home.serverIdentityId, token]);
    if (inFlightEnrollments.has(key)) return;
    const run = whenLaunchUsable().then(async () => {
        if (home.isCurrent?.() === false) return;
        const { enrollCreatedAccountPq } = await import('./enrollCreatedAccountPq');
        const acquired = await acquireTransport?.();
        const isActiveHome = () => areServerProfileIdentifiersEquivalent(home.serverId, getActiveServerSnapshot().serverId);
        try {
            if (await enrollCreatedAccountPq({ ...home, ...acquired?.transport }, token) && isActiveHome()) {
                retirePresentationNotice(ENROLLMENT_NOTICE_KEY);
            }
        } catch (error) {
            if (error instanceof AccountPqModuleLoadError && isActiveHome()) {
                publishPresentationNotice({
                    key: ENROLLMENT_NOTICE_KEY,
                    severity: 'warning',
                    code: error.code,
                    message: t('settingsAccount.accountEncryptionSetupModuleLoadFailed'),
                });
            }
            throw error;
        } finally {
            await acquired?.close();
        }
    }).finally(() => {
        if (inFlightEnrollments.get(key) === run) inFlightEnrollments.delete(key);
    });
    inFlightEnrollments.set(key, run);
    fireAndForget(run, {
        onError: (error) => {
            // Report only codes owned by enrollment. Transport errors may contain sensitive details.
            const code = error instanceof AccountPqModuleLoadError
                ? error.code
                : error instanceof Error && 'code' in error && error.code === 'recipient_key_unavailable'
                    ? error.code
                    : 'account_pq_enrollment_failed';
            console.info(`[fireAndForget] ${ENROLLMENT_NOTICE_KEY}`, code);
            captureExceptionIfEnabled(new Error('Account post-quantum enrollment failed'), {
                tags: { operation: 'account_pq_enrollment', failure_code: code },
            });
        },
    });
}
