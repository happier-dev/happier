import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { useNarrowPage } from './useNarrowPage';
import { VersionPicture } from './VersionPicture';

export const SIDE_GAP_PX = 40;
export const SIDE_GAP_PHONE_PX = 14;

/** What people have today beside what changes, and below them who gets which. */
export function FlagPanel({ sides, children }: Readonly<{
    sides: readonly Readonly<{ choice: DeploymentVersionChoiceView; name: string; who?: string; /** A sentence rather than a number, so it may take a second line. */ whoWraps?: boolean; /** Changes this side; between its name and who gets it, below them on a phone. */ control?: React.ReactNode; below?: React.ReactNode }>[];
    children: React.ReactNode;
}>) {
    const phone = useNarrowPage();
    return (
        <View style={[styles.panel, phone ? styles.panelPhone : null]}>
            {sides.length === 0 ? null : <View style={[styles.sides, phone ? styles.sidesPhone : null]}>
                {sides.map(({ choice, name, who, whoWraps, control, below }) => (
                    <View key={choice.id} style={styles.side} accessibilityLabel={who ? `${name}. ${who}` : name}>
                        <VersionPicture version={choice} />
                        <View style={[styles.sideHead, control && !phone ? styles.sideHeadControl : null]}>
                            <Text variant="heading" emphasis="semiBold" style={styles.sideName} numberOfLines={1}>{name}</Text>
                            {phone ? null : control}
                            {who ? <Text variant="body" style={styles.sideWho} numberOfLines={whoWraps ? 2 : 1}>{who}</Text> : null}
                        </View>
                        {phone && control ? <View style={styles.controlPhone}>{control}</View> : null}
                        {below}
                    </View>
                ))}
            </View>}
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
    sideHeadControl: { alignItems: 'center' },
    controlPhone: { alignItems: 'flex-start' },
    sideName: { color: theme.colors.text.primary, flexGrow: 1, flexShrink: 1 },
    sideWho: { color: theme.colors.text.secondary, flexShrink: 1, fontVariant: ['tabular-nums'] },
}));
