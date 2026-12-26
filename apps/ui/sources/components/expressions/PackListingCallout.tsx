import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { makeRegistryPublishedAssetPackIdV1 } from '@happier-dev/protocol/registries';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildPluginsHomeRoute, buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import type { PublicPackListing } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import { useInstalledAssetCopy } from '@/components/store/catalog/storeAssetsInstalled';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { useRegistryItem } from '@/registries/useRegistryItem';
import { t } from '@/text';

import { assetPackKindWord } from './assetPackKindWord';

/** Room for a pack name and one button, not the popover width cap. */
const CALLOUT_MAX_WIDTH_PX = 320;
const PORTAL_OPTIONS = { ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, sizeToContent: true } as const;

/**
 * A posted sticker from a public pack names its pack and offers Get pack, or says Added and offers Manage in Store
 * once the Account installed it (Plan E): pressing the sticker opens this, never the Store directly. It opens above the
 * sticker, because below the last one stands the composer and who it writes to. The pack's title is the Store listing's own read, made only while the callout is open.
 */
export function PackListingCallout(props: Readonly<{
    testID: string;
    listing: PublicPackListing;
    anchorRef: React.RefObject<View | null>;
    onClose: () => void;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const { listing, onClose, accountLifetime } = props;
    const scope = accountLifetime === undefined ? undefined : accountLifetime?.isCurrent() ? accountLifetime.scope : null;
    const read = useRegistryItem({ kind: 'asset', sourceId: listing.sourceId, itemId: listing.itemId,
        ...(listing.version ? { version: listing.version } : {}) }, scope !== null, { scope: scope ?? undefined });
    const { copy } = useInstalledAssetCopy(makeRegistryPublishedAssetPackIdV1(listing), listing.version, scope);
    const title = read.item?.summary.title ?? copy?.title ?? null;
    const itemType = read.item?.payload.kind === 'asset' ? read.item.payload.itemType : copy?.itemType;
    const detail = [itemType ? assetPackKindWord(itemType) : null, copy ? t('capabilities.store.added') : null]
        .filter(part => part !== null).join(' · ');
    const openRoute = (href: string) => {
        if (accountLifetime === undefined) {
            onClose();
            router.push(href as Href);
        } else if (accountLifetime?.isCurrent()) {
            onClose();
            void openAccountSettingsRoute(accountLifetime.scope.serverId, () => router.push(href as Href));
        }
    };
    if (scope === null) return null;
    return (
        <Popover open anchorRef={props.anchorRef as React.RefObject<View>} placement="top"
            gap={theme.space.s4} onRequestClose={onClose} portal={PORTAL_OPTIONS}>
            {() => (
                <FloatingOverlay surfaceChrome="theme" scrollEnabled={false}>
                    <View testID={props.testID} style={styles.body}>
                        <View style={styles.text}>
                            {title ? <Text testID={`${props.testID}:title`} variant="label" style={styles.title} numberOfLines={2}>{title}</Text>
                                // An unreadable listing still offers Get pack; its page says why it cannot open.
                                : read.error ? null : <Text variant="meta" style={styles.meta}>{t('common.loading')}</Text>}
                            {title && detail ? <Text testID={`${props.testID}:detail`} variant="meta" style={styles.meta}>{detail}</Text> : null}
                        </View>
                        {copy ? <RoundButton testID={`${props.testID}:manage`} size="small" display="secondary"
                            title={t('agentInput.expressions.manageInStore')} onPress={() => openRoute(buildPluginsHomeRoute('app', { view: 'installed', kind: 'asset' }))} />
                            : <RoundButton testID={`${props.testID}:get`} size="small" title={t('agentInput.expressions.getPack')}
                                onPress={() => openRoute(buildStoreListingRoute(listing))} />}
                    </View>
                </FloatingOverlay>
            )}
        </Popover>
    );
}

const styles = StyleSheet.create(theme => ({
    body: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        padding: theme.space.s12,
        maxWidth: CALLOUT_MAX_WIDTH_PX,
    },
    text: {
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    title: {
        color: theme.colors.text.primary,
    },
    meta: {
        color: theme.colors.text.secondary,
    },
}));
