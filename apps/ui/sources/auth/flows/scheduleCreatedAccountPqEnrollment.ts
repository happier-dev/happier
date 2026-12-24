
import { AccountPqModuleLoadError } from '@happier-dev/protocol/crypto/accountPqModuleLoadError';

import { whenLaunchUsable } from '@/boot/launchCurtain';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';

import { publishAccountPqSelfEnrollment } from './accountPqSelfEnrollment';
import type { CreatedAccountHome } from './enrollCreatedAccountPq';

type EnrollmentTransport = Pick<CreatedAccountHome, 'runtimeOrigin' | 'homeCarrier' | 'certificateEndpoint'>;
const ENROLLMENT_NOTICE_KEY = 'auth.createdAccountPqEnrollment';

function readEnrollmentFailureCode(error: unknown): string | undefined {
    if (error instanceof AccountPqModuleLoadError) return error.code;
    if (error instanceof Error && 'code' in error && error.code === 'recipient_key_unavailable') return error.code;
    return undefined;
}

/** The returned promise settles once this run is over, whatever came of it. */
export function scheduleCreatedAccountPqEnrollment(
    home: CreatedAccountHome,
    token: string,
    acquireTransport?: () => Promise<Readonly<{ transport: EnrollmentTransport; close: () => Promise<void> }>>,
): Promise<void> {
    // This device enrolls the Account by itself; a Session waiting on that setup reads it here.
    publishAccountPqSelfEnrollment(home.serverId, { status: 'enrolling' });
    const run = whenLaunchUsable().then(async () => {
        if (home.isCurrent?.() === false) {
            publishAccountPqSelfEnrollment(home.serverId, null);
            return;
        }
        const { enrollCreatedAccountPq } = await import('./enrollCreatedAccountPq');
        const acquired = await acquireTransport?.();
        const isActiveHome = () => areServerProfileIdentifiersEquivalent(home.serverId, getActiveServerSnapshot().serverId);
        try {
            const enrolled = await enrollCreatedAccountPq({ ...home, ...acquired?.transport }, token);
            publishAccountPqSelfEnrollment(home.serverId, enrolled ? { status: 'enrolled' } : null);
            if (enrolled && isActiveHome()) {
                retirePresentationNotice(ENROLLMENT_NOTICE_KEY);
            }
        } catch (error) {
            const code = readEnrollmentFailureCode(error);
            // A sign-in that changed meanwhile owns its own enrollment; this run no longer speaks for the device.
            publishAccountPqSelfEnrollment(home.serverId, home.isCurrent?.() === false ? null : { status: 'failed' });
            if (code && isActiveHome()) {
                publishPresentationNotice({
                    key: ENROLLMENT_NOTICE_KEY,
                    severity: 'warning',
                    code,
                    message: t('settingsAccount.accountEncryptionSetupModuleLoadFailed'),
                });
            }
            throw error;
        } finally {
            await acquired?.close();
        }
    });
    fireAndForget(run, {
        onError: (error) => {
            // Report only codes owned by enrollment. Transport errors may contain sensitive details.
            const code = readEnrollmentFailureCode(error) ?? 'account_pq_enrollment_failed';
            console.info(`[fireAndForget] ${ENROLLMENT_NOTICE_KEY}`, code);
            captureExceptionIfEnabled(new Error('Account post-quantum enrollment failed'), {
                tags: { operation: 'account_pq_enrollment', failure_code: code },
            });
        },
    });
    return run.catch(() => {});
}
