import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';

import { whenLaunchUsable } from '@/boot/launchCurtain';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { CreatedAccountHome } from './enrollCreatedAccountPq';

type EnrollmentTransport = Pick<CreatedAccountHome, 'runtimeOrigin' | 'homeCarrier'>;

export function scheduleCreatedAccountPqEnrollment(
    home: CreatedAccountHome,
    token: string,
    acquireTransport?: () => Promise<Readonly<{ transport: EnrollmentTransport; close: () => Promise<void> }>>,
): void {
    if (!pqcWriterActivationEnabled) return;
    fireAndForget(whenLaunchUsable().then(async () => {
        if (home.isCurrent?.() === false) return;
        const { enrollCreatedAccountPq } = await import('./enrollCreatedAccountPq');
        const acquired = await acquireTransport?.();
        try {
            await enrollCreatedAccountPq({ ...home, ...acquired?.transport }, token);
        } finally {
            await acquired?.close();
        }
    }), { tag: 'auth.createdAccountPqEnrollment' });
}
