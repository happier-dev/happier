import * as React from 'react';
import { useIsFocused, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { HOMES_COLLECTION_ROOT, homeCollectionHref } from '@/components/settings/server/collection/homeCollectionModel';
import { useServerAutoAddFromRoute } from '@/components/settings/server/hooks/useServerAutoAddFromRoute';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { canSetUpServerHomeHere } from '@/sync/domains/server/setup/setupSurfacePolicy';
import { resolveServerProfileScopeId } from '@/sync/domains/server/serverProfiles';
import { HOMES_ADD_SETTINGS } from '@/components/settings/server/serverSettings';
import { SettingAnchor, useSettingRevealRequested } from '@/components/settings/shell/SettingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { AddHomePath } from './addHomeFlowModel';
import { HomeAddForm } from './HomeAddForm';
import { presentAddHomeSheet } from './presentAddHomeSheet';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';

const PERSONAL_HOME_REVEAL_SETTINGS = [HOMES_ADD_SETTINGS.settings.createPersonalHome];
const ADD_HOME_PATHS: readonly AddHomePath[] = ['service', 'other_service', 'direct', 'use_service_as_home', 'server_home'];

function readParam(value: string | string[] | undefined): string | undefined {
    const first = Array.isArray(value) ? value[0] : value;
    const trimmed = typeof first === 'string' ? first.trim() : '';
    return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Settings → Homes → Add a Home's route. Adding a Home is the flow sheet (`openAddHome`): this route keeps only a named
 * Home's automatic connect (`auto=1`, a Personal Home just set up, a link that names its Home), with the form under it
 * for a connect that fails. Anything else reaching the route (Settings search, an old link) opens the sheet over
 * Settings → Homes.
 */
export const HomeAddDraftScreen = React.memo(function HomeAddDraftScreen() {
    const homeAddDraftTitle = useCollectionDraftTitle();
    const router = useRouter();
    // Opened by its address, this route stays Expo's scene under a page that covers it (a pairing link's /restore), which
    // mounts it again. Like Expo's Redirect it acts only in front; else it would replace that page and open a second sheet.
    const focused = useIsFocused();
    const params = useLocalSearchParams<{ address?: string | string[]; path?: string | string[]; auto?: string | string[]; source?: string | string[] }>();
    const initialAddress = readParam(params.address);
    // `/server?url=…&auto=1` (a Personal Home just set up, a link that names its Home): connect it at once.
    const automatic = readParam(params.auto) === '1' && initialAddress !== undefined;
    const autoConnect = useServerAutoAddFromRoute({
        enabled: automatic && focused,
        address: initialAddress,
        source: readParam(params.source) === 'notification' ? 'notification' : 'url',
    });
    const connectedProfile = autoConnect.result?.kind === 'connected' ? autoConnect.result.profile : null;
    React.useEffect(() => {
        if (!connectedProfile || !focused) return;
        // The draft becomes the Home: its page in the collection.
        const result = runGuardedNavigation(() => router.replace(homeCollectionHref(resolveServerProfileScopeId(connectedProfile)) as never));
        if (result !== true) fireAndForget(result, { tag: 'HomeAddDraftScreen.autoConnected' });
    }, [connectedProfile, focused, router]);
    const revealPersonalHome = useSettingRevealRequested(PERSONAL_HOME_REVEAL_SETTINGS);
    const requestedPath = ADD_HOME_PATHS.find((path) => path === readParam(params.path));
    const initialPath = requestedPath ?? (revealPersonalHome && canSetUpServerHomeHere() ? 'server_home' : undefined);
    // The draft row in the rail is titled by the address being typed; it clears when the draft closes.
    const publishDraftTitle = React.useCallback((address: string) => homeAddDraftTitle.publish(address.trim()), [homeAddDraftTitle]);
    React.useEffect(() => {
        if (initialAddress) homeAddDraftTitle.publish(initialAddress);
        return () => homeAddDraftTitle.publish('');
    }, [homeAddDraftTitle, initialAddress]);
    // The route opens the sheet once, with the request it was reached with.
    const sheetOpened = React.useRef(false);
    React.useEffect(() => {
        if (automatic || !focused || sheetOpened.current) return;
        sheetOpened.current = true;
        const result = runGuardedNavigation(() => router.replace(HOMES_COLLECTION_ROOT as never));
        if (result !== true) fireAndForget(result, { tag: 'HomeAddDraftScreen.sheet' });
        presentAddHomeSheet({ initialPath, initialAddress });
    }, [automatic, focused, initialAddress, initialPath, router]);
    const leave = React.useCallback(() => {
        const result = runGuardedNavigation(() => router.replace(HOMES_COLLECTION_ROOT as never));
        if (result !== true) fireAndForget(result, { tag: 'HomeAddDraftScreen.leave' });
    }, [router]);

    if (!automatic) return null;
    return (
        <ItemList keyboardShouldPersistTaps="handled">
            <PageHeader
                testID="settings.homes.draft.header"
                title={t('addFlows.addHome')}
                description={t('addFlows.addHomeDescription')}
                actions={(
                    <RoundButton
                        testID="settings.homes.draft.discard"
                        display="inverted"
                        title={t('addFlows.discard')}
                        onPress={leave}
                    />
                )}
            />
            {automatic && (autoConnect.isConnecting || connectedProfile) ? (
                <SurfaceStateCard
                    testID="settings.homes.draft.connecting"
                    kind="loading"
                    title={t('addFlows.connectingToHome', { address: initialAddress ?? '' })}
                    accessibilitySemantics="status"
                />
            ) : null}
            {automatic && autoConnect.error ? (
                <AttentionBanner testID="settings.homes.draft.autoFailed" tone="warning" title={autoConnect.error} />
            ) : null}
            <ItemGroup surface="none">
                <SettingAnchor setting={HOMES_ADD_SETTINGS.settings.addHome}>
                    <HomeAddForm
                        layout="page"
                        testID="settings.homes.draft.form"
                        initialAddress={initialAddress}
                        initialPath={initialPath}
                        onAddressChange={publishDraftTitle}
                        onClose={leave}
                    />
                </SettingAnchor>
            </ItemGroup>
        </ItemList>
    );
});
