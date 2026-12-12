
import { whenLaunchUsable } from '@/boot/launchCurtain';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';

import type { CreatedAccountHome } from './enrollCreatedAccountPq';

type EnrollmentTransport = Pick<CreatedAccountHome, 'runtimeOrigin' | 'homeCarrier'>;

export function scheduleCreatedAccountPqEnrollment(
    home: CreatedAccountHome,
    token: string,
    acquireTransport?: () => Promise<Readonly<{ transport: EnrollmentTransport; close: () => Promise<void> }>>,
): void {
    fireAndForget(whenLaunchUsable().then(async () => {
        if (home.isCurrent?.() === false) return;
        const { enrollCreatedAccountPq } = await import('./enrollCreatedAccountPq');
        const acquired = await acquireTransport?.();
        try {
            await enrollCreatedAccountPq({ ...home, ...acquired?.transport }, token);
        } finally {
            await acquired?.close();
        }
    }), {
        tag: 'auth.createdAccountPqEnrollment',
        onError: () => {
            // Report the operation without including Home URLs or enrollment material.
            captureExceptionIfEnabled(new Error('Account post-quantum enrollment failed'), {
                tags: { operation: 'account_pq_enrollment' },
            });
        },
    });
}
