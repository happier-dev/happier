import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { useArtifactOperations } from '@/components/artifacts/useArtifactOperations';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';

import type { InstalledAssetRow } from './catalog/storeAssetsInstalled';

const noop = () => {};

/**
 * A pack listing the Account already installed says Added and its version, and offers a quiet Uninstall that asks
 * once, inline (Plan E). Uninstalling deletes the Account's installed copy through the Artifact operations owner;
 * messages keep their exact published references, so they keep showing the stickers.
 */
export function StoreAssetPackInstalled(props: Readonly<{
    /** The installed copy (`useInstalledAssetCopy`). */
    copy: InstalledAssetRow;
    title: string;
    /** What stood beside Use and still applies once it is gone (Like). */
    accessory?: React.ReactNode;
}>) {
    const { artifact, publication } = props.copy;
    if (!publication) return null;
    // Keyed by the copy: an open prompt belongs to the Artifact it would delete and closes when that copy changes.
    return <InstalledPackLine key={artifact.id} artifact={artifact} version={publication.version}
        title={props.title} accessory={props.accessory} />;
}

function InstalledPackLine(props: Readonly<{ artifact: DecryptedArtifact; version: string; title: string; accessory?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const operations = useArtifactOperations(props.artifact, noop);
    const [confirming, setConfirming] = React.useState(false);
    const uninstall = React.useCallback(async () => {
        await operations.removeArtifact(props.artifact, true, true, 'inline');
        setConfirming(false);
    }, [operations, props.artifact]);
    return (
        <View testID="store.asset.installed" style={styles.block}>
            <View style={styles.line}>
                <Icon name="check" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                <Text variant="meta" style={styles.installed}>
                    {`${t('capabilities.store.added')} · ${t('capabilities.store.community.mine.versionLabel', { version: props.version })}`}
                </Text>
                <View style={styles.spacer} />
                {props.accessory}
                {confirming || !operations.canManage ? null : (
                    <RoundButton testID="store.asset.uninstall" size="small" display="quietDestructive"
                        title={t('agentInput.expressions.uninstallPack')} onPress={() => setConfirming(true)} />
                )}
            </View>
            {confirming ? (
                <View testID="store.asset.uninstall.confirm" style={styles.confirm} accessibilityLiveRegion="polite">
                    <View style={styles.confirmText}>
                        <Text variant="label" style={styles.title}>{t('agentInput.expressions.uninstallPackTitle', { name: props.title })}</Text>
                        <Text variant="meta" style={styles.installed}>{t('agentInput.expressions.uninstallPackReason')}</Text>
                    </View>
                    <View style={styles.confirmActions}>
                        <RoundButton testID="store.asset.uninstall.cancel" size="small" display="secondary"
                            title={t('common.cancel')} disabled={operations.deleting} onPress={() => setConfirming(false)} />
                        <RoundButton testID="store.asset.uninstall.confirm.press" size="small" display="destructive"
                            title={t('agentInput.expressions.uninstallPack')} loading={operations.deleting}
                            onPress={() => void uninstall()} />
                    </View>
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    block: {
        marginTop: theme.space.s12,
        gap: theme.space.s8,
    },
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        // Uninstall leaves the line while it asks; the line keeps its height.
        minHeight: HAPPIER_PAGE_METRICS.smallControlHeightPx,
    },
    installed: {
        color: theme.colors.text.secondary,
    },
    title: {
        color: theme.colors.text.primary,
    },
    spacer: {
        flex: 1,
    },
    confirm: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s12,
        padding: theme.space.s12,
        borderRadius: theme.borderRadius.md,
        borderWidth: 1,
        // The lab's confirm band: the danger tint says what the press will do before the button does.
        borderColor: theme.colors.state.danger.border,
        backgroundColor: theme.colors.state.danger.background,
    },
    confirmText: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 240,
        gap: theme.space.s2,
    },
    confirmActions: {
        flexDirection: 'row',
        gap: theme.space.s8,
    },
}));
