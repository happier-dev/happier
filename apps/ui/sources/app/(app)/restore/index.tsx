import * as React from 'react';

import { Platform, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { RestoreIndexEmbedded } from '@/components/onboarding/restore/RestoreIndexEmbedded';
import { AuthRouteStepFrame } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { RestoreScanComputerQrView } from '@/components/account/restore/RestoreScanComputerQrView';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { admitOpaqueInternalReturnPath } from '@/utils/path/routeUtils';
import { t } from '@/text';
import { useAuth } from '@/auth/context/AuthContext';
import {
    useLaunchDestinationBodyMounted,
    useLaunchUsable,
    useMarkLaunchDestinationBodyMounted,
} from '@/boot/launchCurtain';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { LEGACY_PAIRING_UPDATE_REQUIRED_RESTORE_ROUTE_PARAM } from '@/auth/pairing/legacyPairingUpdateRequiredRoute';
import {
    consumeHomeQrInviteRestoreHandoff,
    EXPIRED_HOME_QR_LINK_ENTRY_ROUTE_PARAM,
    EXPIRED_HOME_QR_RESTORE_ROUTE_PARAM,
    HOME_QR_INVITE_RESTORE_ROUTE_PARAM,
    parseHomeQrInviteDeepLink,
} from '@/auth/pairing/pairingUrl';
import type { HomeQrInviteV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import {
    HOME_QR_ENTRY_INTENT_ROUTE_PARAM,
    parseHomeQrEntryIntentRouteParam,
    type HomeQrEntryIntent,
} from '@/auth/pairing/homeQrEntryIntent';

function isBareBrowserRestoreDocument(): boolean {
    if (Platform.OS !== 'web' || isDesktopHost() || typeof window === 'undefined') return false;
    const href = window.location.href;
    // The navigation entry keeps the document's address when the App changes it with pushState.
    return href === window.location.origin + '/restore'
        && window.performance?.getEntriesByType?.('navigation')[0]?.name === href;
}

export default function RestoreIndex() {
    const router = useRouter();
    const { isAuthenticated } = useAuth();
    const launchUsable = useLaunchUsable();
    const restoreBodyMounted = useLaunchDestinationBodyMounted('/restore');
    const params = useLocalSearchParams<Readonly<{
        pairingHandoff?: string | string[];
        legacyPairingUpdateRequired?: string | string[];
        pairingExpired?: string | string[];
        pairingExpiredLinkEntry?: string | string[];
        entryIntent?: string | string[];
        provider?: string | string[];
        reason?: string | string[];
        returnTo?: string | string[];
        view?: string | string[];
    }>>();
    const shouldReplace = !launchUsable && !restoreBodyMounted && isAuthenticated
        && Object.keys(params).length === 0 && isBareBrowserRestoreDocument();
    useMarkLaunchDestinationBodyMounted(!launchUsable && !shouldReplace, '/restore');
    React.useEffect(() => {
        if (shouldReplace) router.replace('/');
    }, [router, shouldReplace]);

    const routedEntryIntent = parseHomeQrEntryIntentRouteParam(
        params[HOME_QR_ENTRY_INTENT_ROUTE_PARAM],
    );
    const [navigationLock, setNavigationLock] = React.useState<{
        entryIntent: HomeQrEntryIntent;
        pairingLink: string | null;
    } | null>(null);
    const navigationLocked = navigationLock !== null;
    const entryIntent = navigationLock?.entryIntent ?? routedEntryIntent ?? 'enter_home';
    const routedPairingHandoff = Array.isArray(params[HOME_QR_INVITE_RESTORE_ROUTE_PARAM])
        ? params[HOME_QR_INVITE_RESTORE_ROUTE_PARAM][0] ?? null
        : params[HOME_QR_INVITE_RESTORE_ROUTE_PARAM] ?? null;
    const [routedInvite, setRoutedInvite] = React.useState<{
        handle: string;
        intent: HomeQrEntryIntent;
        link: string | null;
    } | null>(null);
    // The direction of the link handed to this route. It picks the page before the body mounts.
    const [routedInviteDirection, setRoutedInviteDirection] = React.useState<HomeQrInviteV2['direction'] | null>(null);
    // A new device's code scanned or pasted on this route: asked about on the same sheet as a handed-over one.
    const [inPlaceRequesterLink, setInPlaceRequesterLink] = React.useState<string | null>(null);
    const currentRoutedInvite = routedInvite && routedInvite.handle === routedPairingHandoff && routedInvite.intent === routedEntryIntent
        ? routedInvite
        : null;
    const initialPairingLink = navigationLock ? navigationLock.pairingLink : inPlaceRequesterLink ?? currentRoutedInvite?.link ?? null;
    const onNavigationLockChange = React.useCallback((locked: boolean) => {
        setNavigationLock(locked ? { entryIntent, pairingLink: initialPairingLink } : null);
    }, [entryIntent, initialPairingLink]);
    const awaitingRoutedInvite = !navigationLocked && Boolean(routedPairingHandoff && routedEntryIntent && !currentRoutedInvite);
    React.useEffect(() => {
        // A routed invite may arrive while the current attempt is committing. Leave
        // it in the one-time handoff until the scanner releases its navigation lock.
        if (!awaitingRoutedInvite || !routedPairingHandoff || !routedEntryIntent) return;
        const link = consumeHomeQrInviteRestoreHandoff(routedPairingHandoff);
        setRoutedInvite((current) => current?.handle === routedPairingHandoff && current.intent === routedEntryIntent
            ? current
            : { handle: routedPairingHandoff, intent: routedEntryIntent, link });
        setRoutedInviteDirection(link ? parseHomeQrInviteDeepLink(link)?.invite.direction ?? null : null);
    }, [awaitingRoutedInvite, routedPairingHandoff, routedEntryIntent]);
    const expiredPairing = params[EXPIRED_HOME_QR_RESTORE_ROUTE_PARAM];
    const expiredTrustedResult = expiredPairing === 'trusted_home_displays'
        ? (params[EXPIRED_HOME_QR_LINK_ENTRY_ROUTE_PARAM] === '1' ? 'expired_link' : 'expired')
        : undefined;
    // A requester-displayed code makes this device the approver: it adds the new device to its Home rather than
    // adding or restoring a Home here, so the page is that device's question and nothing else.
    const asksRequesterQuestion = inPlaceRequesterLink !== null || routedInviteDirection === 'requester_displays'
        || expiredPairing === 'requester_displays';
    // `view=link` (a dead terminal link's "Enter URL manually") opens on the link field.
    const requestedView = Array.isArray(params.view) ? params.view[0] : params.view;
    const restoreRedirectReason = Array.isArray(params.reason) ? params.reason[0] : params.reason;
    const restoreRedirectProvider = Array.isArray(params.provider) ? params.provider[0] : params.provider;
    const hasProviderRestoreRedirect = restoreRedirectReason === 'provider_already_linked'
        && typeof restoreRedirectProvider === 'string'
        && restoreRedirectProvider.trim().length > 0;
    const certificateVerified = restoreRedirectReason === 'certificate_verified';
    const returnTo = admitOpaqueInternalReturnPath(Array.isArray(params.returnTo) ? params.returnTo[0] : params.returnTo) ?? undefined;
    const handleBack = React.useCallback(() => {
        safeRouterBack({
            router,
            fallbackHref: entryIntent === 'add_home' ? '/settings/account' : '/',
        });
    }, [entryIntent, router]);
    const legacyPairingUpdateRequiredParam = params[LEGACY_PAIRING_UPDATE_REQUIRED_RESTORE_ROUTE_PARAM];
    const legacyPairingUpdateRequired = (
        Array.isArray(legacyPairingUpdateRequiredParam)
            ? legacyPairingUpdateRequiredParam[0]
            : legacyPairingUpdateRequiredParam
    ) === '1';
    if (shouldReplace) return null;
    return (
        <View
            testID="unauth-shell-route-restore"
            style={{ flex: 1 }}
        >
            {/* A handed-over link is read before either page draws, so the wrong one never shows for a frame. */}
            {awaitingRoutedInvite ? null : asksRequesterQuestion ? (
                // A new device's code: its question on the connect family sheet, the phone at the end of the line. The
                // view draws the sheet itself through every state (ask, Adding, a problem) and closes back from it.
                <RestoreScanComputerQrView
                    entryIntent={entryIntent}
                    initialPairingLink={initialPairingLink}
                    initialResult={expiredPairing === 'requester_displays' && !initialPairingLink ? 'expired_requester' : undefined}
                    onBack={handleBack}
                    onNavigationLockChange={onNavigationLockChange}
                />
            ) : (
                <AuthRouteStepFrame
                    routeBack
                    testID="restore-wizard"
                    progress={{ index: 1, count: 3 }}
                    title={t(entryIntent === 'add_home' ? 'setupOnboarding.addHomeTitle' : 'setupOnboarding.authRestoreTitle')}
                    subtitle={t(entryIntent === 'add_home' ? 'setupOnboarding.addHomeSubtitle' : 'setupOnboarding.authRestoreSubtitle')}
                    onBack={handleBack}
                    backDisabled={navigationLocked}
                    // Signing in here, each way titles itself; adding a Home keeps the route's title.
                    bodyOwnsHeading={entryIntent === 'enter_home'}
                >
                    <View testID="restore-route-content">
                        <RestoreIndexEmbedded
                            entryIntent={entryIntent}
                            returnTo={returnTo}
                            certificateVerified={certificateVerified}
                            initialView={hasProviderRestoreRedirect || certificateVerified ? 'qr' : requestedView === 'link' ? 'paste' : undefined}
                            onBack={handleBack}
                            initialPairingLink={initialPairingLink}
                            initialResult={legacyPairingUpdateRequired ? 'legacy_pairing' : expiredTrustedResult}
                            onNavigationLockChange={onNavigationLockChange}
                            onRequesterInvite={setInPlaceRequesterLink}
                        />
                    </View>
                </AuthRouteStepFrame>
            )}
        </View>
    );
}
