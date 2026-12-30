import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { VersionPicture } from './VersionPicture';

export const SIDE_GAP_PX = 40;
export const SIDE_GAP_PHONE_PX = 14;

/** What people have today beside what changes, and below them who gets which. */
export function FlagPanel({ sides, children }: Readonly<{
    sides: readonly Readonly<{ choice: DeploymentVersionChoiceView; name: string; who?: string; below?: React.ReactNode }>[];
    children: React.ReactNode;
}>) {
    const phone = useDeviceType() === 'phone';
    return (
        <View style={[styles.panel, phone ? styles.panelPhone : null]}>
            <View style={[styles.sides, phone ? styles.sidesPhone : null]}>
                {sides.map(({ choice, name, who, below }) => (
                    <View key={choice.id} style={styles.side} accessibilityLabel={who ? `${name}. ${who}` : name}>
                        <VersionPicture version={choice} />
                        <View style={styles.sideHead}>
                            <Text variant="heading" emphasis="semiBold" style={styles.sideName} numberOfLines={1}>{name}</Text>
                            {who ? <Text variant="body" style={styles.sideWho} numberOfLines={1}>{who}</Text> : null}
                        </View>
                        {below}
                    </View>
                ))}
            </View>
            {children}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    panel: { borderRadius: theme.borderRadius.xxl, backgroundColor: theme.colors.surface.inset, padding: theme.space.s20, gap: theme.space.s20 },
    panelPhone: { padding: theme.space.s12 },
    sides: { flexDirection: 'row', gap: SIDE_GAP_PX },
    sidesPhone: { flexWrap: 'wrap', gap: SIDE_GAP_PHONE_PX },
    side: { flex: 1, minWidth: 130, gap: theme.space.s10 },
    sideHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8 },
    sideName: { color: theme.colors.text.primary, flexGrow: 1, flexShrink: 1 },
    sideWho: { color: theme.colors.text.secondary, flexShrink: 1, fontVariant: ['tabular-nums'] },
}));
