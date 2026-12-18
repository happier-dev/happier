import { router, useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { useAuth } from '@/auth/context/AuthContext';
import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import { t } from '@/text';

export default function LegacyAccountRoute() {
    const params = useLocalSearchParams();
    const auth = useAuth();
    const decision = React.useMemo(() => {
        if (typeof params.accountConnectKey === 'string' && params.accountConnectKey.trim()) {
            return { kind: 'legacy-account-connect' as const };
        }
        if (typeof params.server === 'string' && params.server) {
            return {
                kind: 'redirect' as const,
                href: { pathname: '/settings/account' as const, params: { server: params.server } },
            };
        }
        return { kind: 'redirect' as const, href: '/settings/account' as const };
    }, [params.accountConnectKey, params.server]);
    React.useEffect(() => {
        if (decision.kind === 'redirect') {
            router.replace(decision.href);
        }
    }, [decision]);

    if (decision.kind === 'redirect') return null;
    // The connect family's problem state: an older account link can't add this device any more, with one way on.
    return <ConnectFamilyFrame
        testID="legacy-account-qr"
        signedIn={auth.isAuthenticated}
        end="phone"
        phase="problem"
        problem
        title={t('connect.updateRequiredTitle')}
        subtitle={t('connect.legacyAccountQrUnavailable')}
        onBack={() => router.replace('/')}
        primary={auth.isAuthenticated ? {
            testID: 'legacy-account-create-new-qr',
            label: t('connect.generateNewQrCode'),
            onPress: () => router.replace('/settings/add-phone'),
        } : {
            testID: 'legacy-account-create-new-qr',
            label: t('connect.scanNewQr'),
            onPress: () => router.replace('/restore'),
        }}
    />;
}
