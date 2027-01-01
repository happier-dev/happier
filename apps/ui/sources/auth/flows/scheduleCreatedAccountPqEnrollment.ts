
import { AccountPqModuleLoadError } from '@happier-dev/protocol/crypto/accountPqModuleLoadError';

import { whenLaunchUsable } from '@/boot/launchCurtain';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readTokenAccountId } from '@/utils/auth/parseToken';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';

import { beginAccountPqSelfEnrollment, completeAccountPqSelfEnrollment } from './accountPqSelfEnrollment';
import type { CreatedAccountHome } from './enrollCreatedAccountPq';

type EnrollmentTransport = Pick<CreatedAccountHome, 'runtimeOrigin' | 'homeCarrier' | 'certificateEndpoint'>;
type EnrollmentTransportLease = Readonly<{ transport: EnrollmentTransport; close: () => Promise<void> }>;
const ENROLLMENT_NOTICE_KEY = 'auth.createdAccountPqEnrollment';

function readEnrollmentFailureCode(error: unknown): string | undefined {
    if (error instanceof AccountPqModuleLoadError) return error.code;
    if (error instanceof Error && 'code' in error && error.code === 'recipient_key_unavailable') return error.code;
    return undefined;
}

/** The returned promise settles once this run is over, whatever came of it. */
export function scheduleCreatedAccountPqEnrollment(
    target: CreatedAccountHome | Readonly<{
        serverId: string;
        resolveHome: () => Promise<CreatedAccountHome | null>;
        recipientAlreadyAvailable?: true;
        /** A Plain Account's signing key. Nothing waits for it and nothing on screen reports it. */
        signingKeyOnly?: true;
    }>,
    token: string,
    acquireTransport?: () => Promise<EnrollmentTransportLease>,
): Promise<void> {
    const scope = createServerAccountScope(target.serverId, readTokenAccountId({ token }));
    const signingKeyOnly = 'signingKeyOnly' in target && target.signingKeyOnly === true;
    const publish = (state: Parameters<typeof completeAccountPqSelfEnrollment>[2]) =>
        scope ? completeAccountPqSelfEnrollment(scope, completion, signingKeyOnly ? null : state) : true;
    let startNow = () => {};
    const neededNow = new Promise<void>(resolve => { startNow = resolve; });
    const run = Promise.resolve().then(async () => {
        let home: CreatedAccountHome | null = null;
        const isActiveSignIn = () => home?.isCurrent?.() !== false
            && areServerProfileIdentifiersEquivalent(target.serverId, getActiveServerSnapshot().serverId);
        let acquired: EnrollmentTransportLease | undefined;
        try {
            home = 'resolveHome' in target ? await target.resolveHome() : target;
            // In the background after the first page, or at once for work that needs the new key.
            if (home) await Promise.race([whenLaunchUsable(), neededNow]);
            if (!home || home.isCurrent?.() === false) {
                publish(null);
                return;
            }
            const { enrollCreatedAccountPq } = await import('./enrollCreatedAccountPq');
            acquired = await acquireTransport?.();
            const enrolled = await enrollCreatedAccountPq({
                ...home, ...acquired?.transport, ...(signingKeyOnly ? { signingKeyOnly: true as const } : {}),
            }, token);
            const published = publish(enrolled ? { status: 'enrolled' } : null);
            if (published && enrolled && isActiveSignIn()) {
                retirePresentationNotice(ENROLLMENT_NOTICE_KEY);
            }
        } catch (error) {
            const code = readEnrollmentFailureCode(error);
            // A sign-in that changed meanwhile owns its own enrollment; this run no longer speaks for the device.
            const published = publish(!home || home.isCurrent?.() === false ? null : { status: 'failed' });
            if (published && code && !signingKeyOnly && home && isActiveSignIn()) {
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
    const completion = run.catch(() => {});
    // Publish before resolving the transport. An available recipient only needs background verification.
    if (scope) {
        beginAccountPqSelfEnrollment(scope, completion,
            !signingKeyOnly && !('recipientAlreadyAvailable' in target && target.recipientAlreadyAvailable), startNow);
    }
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
    return completion;
}
