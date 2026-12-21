import type { AuthCredentialLifecycleResult, HomeCredentialTarget } from '@/auth/context/AuthContext';
import type { CreatedAccountHome } from '@/auth/flows/enrollCreatedAccountPq';
import type { AuthCredentials, RecoveryKeyReminderTarget } from '@/auth/storage/tokenStorage';
import { completeHomeCredentialAuthentication, type HomeCredentialAuthenticationCompletion } from '@/components/account/auth/completeHomeCredentialAuthentication';

import type { EmailPasswordAuthOutcome } from './EmailPasswordAuthPanel';

export type EmailPasswordAuthenticationCompletion = HomeCredentialAuthenticationCompletion;

export async function completeEmailPasswordAuthentication(params: Readonly<{
    outcome: EmailPasswordAuthOutcome;
    target: HomeCredentialTarget;
    /**
     * Whose recovery key the reminder is about. Defaults to the Home `target`; an Account created on
     * an account service names that service, so the Home's own reminder is never touched.
     */
    reminderTarget?: RecoveryKeyReminderTarget;
    pqEnrollmentHome?: CreatedAccountHome;
    signal?: AbortSignal;
    loginWithCredentials: (
        credentials: AuthCredentials,
        options: Readonly<{ target: HomeCredentialTarget; signInMethodId: string }>,
    ) => Promise<AuthCredentialLifecycleResult>;
    onCompleted: () => void | Promise<void>;
}>): Promise<EmailPasswordAuthenticationCompletion> {
    return await completeHomeCredentialAuthentication({ ...params, signInMethodId: 'email_password' });
}
