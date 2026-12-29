import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import {
    communityIndexCatalogUrlV1,
    communityStoreListingPageUrlV1,
    findCommunityIndexRegistrySourceV1,
    registrySourceSupportsKindV1,
    type RegistryKindV1,
} from '@happier-dev/protocol/registries';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildStoreListingRoute, storeListingRoutePath } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { Modal } from '@/modal';
import { readHomeCommunityIndexUrl, useHomeCommunitySource } from '@/registries/homeCommunitySource';
import { listAppRegistrySources } from '@/registries/appRegistrySources';
import type { StorePublishDestination } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { PromptLibraryCatalogValueSnapshot } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { usePromptLibraryCatalogSelection } from '@/sync/store/usePromptLibraryCatalog';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { resolveAppUrlProtocol } from '@/utils/url/appScheme';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

function publicationIndexEndpoint(destination: StorePublishDestination): string | undefined {
    if (destination.kind === 'account_service') return destination.endpoint;
    const home = getServerProfileById(destination.scope.serverId);
    return home ? readHomeCommunityIndexUrl(home) : undefined;
}

type Publication = Readonly<{
    destination: StorePublishDestination;
    listingKind: RegistryKindV1;
    slug: string;
    version: string;
}>;

export function usePublishedListingTarget(publication: Publication | null) {
    const { destination, listingKind, slug, version } = publication ?? {};
    const endpoint = destination && publicationIndexEndpoint(destination);
    const website = endpoint !== undefined && communityIndexCatalogUrlV1(endpoint) === communityIndexCatalogUrlV1(HAPPIER_CLOUD_ORIGIN);
    const homeCommunitySource = useHomeCommunitySource(destination?.scope ?? null, endpoint !== undefined && !website);
    const selectSource = React.useCallback((snapshot: PromptLibraryCatalogValueSnapshot<'registry-sources'>) => {
        if (!endpoint || !snapshot.value || !listingKind) return undefined;
        const source = findCommunityIndexRegistrySourceV1(listAppRegistrySources({ record: snapshot.value, pluginSources: [], homeCommunitySource }), endpoint);
        return source && registrySourceSupportsKindV1(source, listingKind) ? source.id : undefined;
    }, [endpoint, homeCommunitySource, listingKind]);
    const scope = destination?.scope ?? null;
    const sourceId = usePromptLibraryCatalogSelection('registry-sources', selectSource, scope,
        { enabled: endpoint !== undefined && !website, rowOnly: true });
    return React.useMemo(() => {
        if (!scope || !slug) return null;
        if (website) return { kind: 'website', scope, href: communityStoreListingPageUrlV1(slug).href } as const;
        if (sourceId && listingKind && version) return {
            kind: 'native', scope, route: buildStoreListingRoute({ type: 'registryItem', kind: listingKind, sourceId, itemId: slug, version }),
        } as const;
        return null;
    }, [listingKind, scope, slug, sourceId, version, website]);
}

export function StorePublishedListingActions(props: Readonly<{
    target: NonNullable<ReturnType<typeof usePublishedListingTarget>>;
    canCopy?: boolean;
    onNavigate?: () => void;
    testIDPrefix: string;
}>) {
    const { target, canCopy, onNavigate, testIDPrefix } = props;
    const router = useRouter();
    const { theme } = useUnistyles();
    const [copied, setCopied] = React.useState(false);
    // Beside a sheet's own actions the links stay quiet (lab share-publish-published); a page header's one action is a button.
    const quiet = canCopy === true;
    const display = quiet ? 'inverted' : 'secondary';
    const copy = useClipboardWrite(target.scope, { enabled: quiet });

    return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 }}>
        <RoundButton display={display} title={t('capabilities.store.community.publish.openListing')}
            leading={<Icon name="arrow-square-out" size={ICON_SIZE.xs} color={quiet ? theme.colors.text.secondary : theme.colors.text.primary} />}
            testID={`${testIDPrefix}.openListing`} action={async () => {
                if (target.kind === 'website') {
                    await openExternalUrl(target.href);
                } else if (onNavigate) {
                    await runGuardedNavigation(() => {
                        onNavigate();
                        router.push(target.route);
                    });
                } else {
                    router.push(target.route);
                }
            }} />
        {canCopy ? <RoundButton display={display} title={t(copied ? 'shareSheet.linkCopied' : 'shareSheet.copyLink')}
            leading={<Icon name={copied ? 'check' : 'link'} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
            testID={`${testIDPrefix}.copyLink`} action={async () => {
                let href: string;
                if (target.kind === 'website') {
                    href = target.href;
                } else {
                    const path = storeListingRoutePath(target.route);
                    const origin = Platform.OS === 'web' && globalThis.location?.origin;
                    href = origin && origin !== 'null' ? new URL(path, origin).href : `${resolveAppUrlProtocol()}//${path}`;
                }
                const success = await copy(href);
                setCopied(success);
                if (!success) Modal.alert(t('common.error'), t('shareSheet.copyLinkFailed'));
            }} /> : null}
    </View>;
}
