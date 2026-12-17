import * as React from 'react';

import { useAuth } from '@/auth/context/AuthContext';
import { Modal } from '@/modal';
import { signOutEverywhere } from '@/sync/ops/account/signOutEverywhere';
import { t } from '@/text';

type SignOutEverywherePrompt = Readonly<{ title: string; body: string }>;

/** Asks, then signs every other device and computer out of the Account while this device stays signed in. */
export function useSignOutEverywhere() {
    const { credentials, loginWithCredentials } = useAuth();
    const [isSigningOut, setIsSigningOut] = React.useState(false);
    const isRunningRef = React.useRef(false);

    const confirmAndSignOutEverywhere = React.useCallback(async (prompt: SignOutEverywherePrompt) => {
        if (!credentials || isRunningRef.current) return;
        isRunningRef.current = true;
        try {
            const confirmed = await Modal.confirm(prompt.title, prompt.body, {
                confirmText: t('settingsAccount.signOutEverywhere'),
                destructive: true,
            });
            if (!confirmed) return;

            setIsSigningOut(true);
            const result = await signOutEverywhere(credentials);
            // From memory, not from storage: a refused request in the background may have cleared what was stored.
            if (result.token) await loginWithCredentials({ ...credentials, token: result.token });
            await Modal.alertAsync(
                result.confirmed ? t('settingsAccount.signOutEverywhereDone') : t('common.error'),
                result.confirmed ? t('settingsAccount.signOutEverywhereDoneBody') : t('settingsAccount.signOutEverywhereFailed'),
            );
        } finally {
            isRunningRef.current = false;
            setIsSigningOut(false);
        }
    }, [credentials, loginWithCredentials]);

    return { isSigningOut, confirmAndSignOutEverywhere };
}
