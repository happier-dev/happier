import * as React from 'react';

import { BackupVaultCheckoutIdV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';

import { readDeviceLocalStorageString, writeDeviceLocalStorageString } from '@/auth/storage/deviceLocalStorage';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ACCOUNT_SECURITY_EMAIL_PASSWORD_CONNECT_INTENT } from '@/components/settings/account/openAccountSecurityForHome';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { Modal } from '@/modal';
import { fetchBackupVaultCheckoutEmail } from '@/sync/api/account/apiAccountPlan';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';

const PROFILE_SCOPE_KEYS = { profileScope: true } as const;

export function useBackupVaultCheckoutEmailOffer(checkoutId: string | undefined) {
    const { replaceAdmitted } = useRouter();
    const profileScope = useStorage(state => checkoutId ? state.profileScope : null, PROFILE_SCOPE_KEYS);

    React.useEffect(() => {
        if (!profileScope || !checkoutId || !BackupVaultCheckoutIdV1Schema.safeParse(checkoutId).success) return;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const current = () => !controller.signal.aborted && lifetime.isCurrent();
        const marker = `vault-checkout-email-offered:${serverAccountScopedResourceKey(lifetime.scope, checkoutId)}`;

        void (async () => {
            if (await readDeviceLocalStorageString(marker) || !current()) return;
            const email = await fetchBackupVaultCheckoutEmail(checkoutId, controller.signal);
            if (!email || !current()) return;
            await writeDeviceLocalStorageString(marker, '1');
            if (!current()) return;
            const accepted = await Modal.confirm(t('planSurface.vaultCheckoutEmailOffer', { email }), undefined, {
                confirmText: t('common.continue'),
                cancelText: t('planSurface.notNow'),
                signal: controller.signal,
            });
            if (!accepted || !current()) return;
            replaceAdmitted({
                pathname: SETTINGS_ROUTES.accountSecurity,
                params: { serverId: lifetime.scope.serverId, intent: ACCOUNT_SECURITY_EMAIL_PASSWORD_CONNECT_INTENT, vaultCheckoutId: checkoutId },
            });
        })().catch(() => {
            // Optional purchase follow-up. A failed read or unavailable local storage leaves Settings usable.
        });
        return () => {
            controller.abort();
            retirement.dispose();
        };
    }, [checkoutId, profileScope, replaceAdmitted]);
}
