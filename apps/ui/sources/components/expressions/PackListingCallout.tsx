import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { makeRegistryPublishedAssetPackIdV1 } from '@happier-dev/protocol/registries';

import { Modal, type CustomModalInjectedProps } from '@/modal';
import { createAnchoredSheetChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildPluginsHomeRoute, buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import type { PublicPackListing } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import { readInstalledAssetCopy, useInstalledAssetCopy, type InstalledAssetCopySummary } from '@/components/store/catalog/storeAssetsInstalled';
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
type PackListingCalloutProps = Readonly<{
    testID: string;
    listing: PublicPackListing;
    onClose: () => void;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>;

export function PackListingCallout(props: PackListingCalloutProps & Readonly<{
    anchorRef: React.RefObject<View | null>;
}>) {
    const { theme } = useUnistyles();
    return (
        <Popover open anchorRef={props.anchorRef as React.RefObject<View>} placement="top"
            gap={theme.space.s4} onRequestClose={props.onClose} portal={PORTAL_OPTIONS}>
            {() => (
                <FloatingOverlay surfaceChrome="theme" scrollEnabled={false}>
                    <ObservedPackListingCallout {...props} />
                </FloatingOverlay>
            )}
        </Popover>
    );
}

function ObservedPackListingCallout(props: PackListingCalloutProps) {
    const { listing, accountLifetime } = props;
    const { copy } = useInstalledAssetCopy(makeRegistryPublishedAssetPackIdV1(listing), listing.version, accountLifetime ? accountLifetime.scope : accountLifetime);
    return <PackListingCalloutBody {...props} copy={copy} />;
}

function PackListingCalloutBody(props: PackListingCalloutProps & Readonly<{ copy: InstalledAssetCopySummary | null }>) {
    const router = useRouter();
    const { listing, onClose, accountLifetime, copy } = props;
    const scope = accountLifetime === undefined ? undefined : accountLifetime?.isCurrent() ? accountLifetime.scope : null;
    const read = useRegistryItem({ kind: 'asset', sourceId: listing.sourceId, itemId: listing.itemId,
        ...(listing.version ? { version: listing.version } : {}) }, scope !== null, { scope: scope ?? undefined });
    const title = read.item?.summary.title ?? copy?.title ?? null;
    const itemType = read.item?.payload.kind === 'asset' ? read.item.payload.itemType : copy?.itemType;
    const detail = [itemType ? assetPackKindWord(itemType) : null, copy ? t('capabilities.store.added') : null]
        .filter(part => part !== null).join(' · ');
    const openRoute = (href: Href) => {
        if (accountLifetime === undefined) {
            onClose();
            router.push(href);
        } else if (accountLifetime?.isCurrent()) {
            onClose();
            void openAccountSettingsRoute(accountLifetime.scope.serverId, () => router.push(href));
        }
    };
    if (scope === null) return null;
    return (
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
    );
}

function HostedPackListingCallout(props: CustomModalInjectedProps & Readonly<{
    listing: PublicPackListing;
    accountLifetime: ServerAccountScopeLifetime;
    mountSignal?: AbortSignal;
    copy: InstalledAssetCopySummary | null;
}>) {
    const { onClose, accountLifetime, mountSignal } = props;
    React.useEffect(() => {
        if (mountSignal?.aborted || !accountLifetime.isCurrent()) {
            onClose();
            return;
        }
        const subscription = accountLifetime.onRetire(onClose);
        mountSignal?.addEventListener('abort', onClose, { once: true });
        return () => {
            subscription.dispose();
            mountSignal?.removeEventListener('abort', onClose);
        };
    }, [accountLifetime, mountSignal, onClose]);
    return <PackListingCalloutBody {...props} testID="hosted-expression-pack" />;
}

export async function showHostedPackListingCallout(input: Readonly<{
    listing: PublicPackListing;
    accountLifetime: ServerAccountScopeLifetime;
    mountSignal?: AbortSignal;
    anchor?: PopoverAnchor;
    signal?: AbortSignal;
}>): Promise<void> {
    const { anchor, signal, ...props } = input;
    const { accountLifetime, listing, mountSignal } = props;
    const copy = await readInstalledAssetCopy(accountLifetime, makeRegistryPublishedAssetPackIdV1(listing), listing.version, signal)
        .catch(() => null);
    if (signal?.aborted || mountSignal?.aborted || !accountLifetime.isCurrent()) return;
    const chrome = createAnchoredSheetChrome({
        anchor, header: 'none', title: t('agentInput.expressions.typeSticker'),
    });
    Modal.show({
        component: HostedPackListingCallout,
        props: { ...props, copy },
        chrome: { ...chrome, dimensions: { ...chrome.dimensions, width: CALLOUT_MAX_WIDTH_PX } },
    });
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
