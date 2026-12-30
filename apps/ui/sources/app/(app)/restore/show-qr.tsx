import * as React from 'react';

import { useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';

import { RestoreIndexEmbedded } from '@/components/onboarding/restore/RestoreIndexEmbedded';
import { HOME_QR_ENTRY_INTENT_ROUTE_PARAM, parseHomeQrEntryIntentRouteParam } from '@/auth/pairing/homeQrEntryIntent';
import { AuthRouteStepFrame } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { t } from '@/text';

/**
 * The QR this device shows for a known Home, as its own route. It is the same step as the restore
 * route's QR view, so it takes the same frame and heading rather than a body with no title.
 */
export default function RestoreShowQrRoute() {
    const router = useRouter();
    const params = useLocalSearchParams<{ serverId?: string | string[]; entryIntent?: string | string[]; repairAccountId?: string | string[] }>();
    const rawServerId = Array.isArray(params.serverId) ? params.serverId[0] : params.serverId;
    const targetProfileId = typeof rawServerId === 'string' ? rawServerId.trim() : '';
    const rawRepairAccountId = Array.isArray(params.repairAccountId) ? params.repairAccountId[0] : params.repairAccountId;
    const repairAccountId = rawRepairAccountId?.trim() || undefined;
    const entryIntent = repairAccountId ? 'enter_home' : parseHomeQrEntryIntentRouteParam(params[HOME_QR_ENTRY_INTENT_ROUTE_PARAM]) ?? 'enter_home';
    const [navigationLocked, setNavigationLocked] = React.useState(false);
    const handleBack = React.useCallback(() => {
        if (navigationLocked) return;
        safeRouterBack({ router, fallbackHref: repairAccountId ? '/settings/account' : '/restore' });
    }, [navigationLocked, repairAccountId, router]);

    return (
        <AuthRouteStepFrame
            routeBack
            testID="restore-show-qr"
            title={t(repairAccountId ? 'status.encryptedRepairNeeded' : entryIntent === 'add_home' ? 'setupOnboarding.addHomeTitle' : 'setupOnboarding.authRestoreTitle')}
            subtitle={t(entryIntent === 'add_home' ? 'setupOnboarding.addHomeSubtitle' : 'setupOnboarding.authRestoreSubtitle')}
            onBack={handleBack}
            backDisabled={navigationLocked}
            bodyOwnsHeading={entryIntent === 'enter_home'}
        >
            <View testID="restore-route-content">
                <RestoreIndexEmbedded
                    entryIntent={entryIntent}
                    initialView="qr"
                    reverseTargetProfileId={targetProfileId || undefined}
                    repairAccountId={repairAccountId}
                    onBack={handleBack}
                    onNavigationLockChange={setNavigationLocked}
                />
            </View>
        </AuthRouteStepFrame>
    );
}
