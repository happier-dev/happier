import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import type { StoreListingReference } from '@/components/settings/plugins/model/storeListingSelection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { useRegistryItem } from '@/registries/useRegistryItem';
import { t } from '@/text';

import { assetPackKindWord } from './assetPackKindWord';

export type PublicPackListing = Extract<StoreListingReference, { type: 'registryItem'; kind: 'asset' }>;

/** Room for a pack name and one button, not the popover width cap. */
const CALLOUT_MAX_WIDTH_PX = 320;
const PORTAL_OPTIONS = { ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, sizeToContent: true } as const;

/**
 * A posted sticker from a public pack names its pack and offers Get pack (Plan E): pressing the sticker opens this,
 * never the Store directly. The pack's title is the Store listing's own read, made only while the callout is open.
 */
export function PackListingCallout(props: Readonly<{
    testID: string;
    listing: PublicPackListing;
    anchorRef: React.RefObject<View | null>;
    onClose: () => void;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const { listing, onClose } = props;
    const read = useRegistryItem({ kind: 'asset', sourceId: listing.sourceId, itemId: listing.itemId,
        ...(listing.version ? { version: listing.version } : {}) });
    const title = read.item?.summary.title ?? null;
    const kind = read.item?.payload.kind === 'asset' ? assetPackKindWord(read.item.payload.itemType) : null;
    const getPack = React.useCallback(() => {
        onClose();
        router.push(buildStoreListingRoute(listing) as Href);
    }, [listing, onClose, router]);
    return (
        <Popover open anchorRef={props.anchorRef as React.RefObject<View>} placement="bottom" anchorAlignVertical="start"
            gap={theme.space.s4} onRequestClose={onClose} portal={PORTAL_OPTIONS}>
            {() => (
                <FloatingOverlay surfaceChrome="theme" scrollEnabled={false}>
                    <View testID={props.testID} style={styles.body}>
                        <View style={styles.text}>
                            {title ? <Text testID={`${props.testID}:title`} variant="label" numberOfLines={2}>{title}</Text>
                                // An unreadable listing still offers Get pack; its page says why it cannot open.
                                : read.error ? null : <Text variant="meta" style={styles.meta}>{t('common.loading')}</Text>}
                            {title && kind ? <Text variant="meta" style={styles.meta}>{kind}</Text> : null}
                        </View>
                        <RoundButton testID={`${props.testID}:get`} size="small" title={t('agentInput.expressions.getPack')}
                            onPress={getPack} />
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
        flexShrink: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    meta: {
        color: theme.colors.text.secondary,
    },
}));
