import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { VersionPicture } from './VersionPicture';

const FANNED = 5, FANNED_PHONE = 3;

/** Flags that can go together: a small fan of them, what they have in common, and one thing to do. */
export const FlagPile = React.memo(function FlagPile({ testID, title, body, pictures, action, phone, children }: Readonly<{
    testID: string;
    title: string;
    body: string;
    pictures: readonly DeploymentVersionChoiceView[];
    action: Readonly<{ title: string; onPress: () => void }> | null;
    phone: boolean;
    children: React.ReactNode;
}>) {
    const [open, setOpen] = React.useState(false);
    const fanned = phone ? FANNED_PHONE : FANNED;
    return (
        <View testID={testID} style={styles.pile}>
            <ExpandableItem expanded={open} onExpandedChange={setOpen} showDivider={false} header={() => (
                <View style={[styles.head, phone ? styles.headPhone : null]}>
                    <View style={[styles.fan, { width: 84 + (Math.min(fanned, pictures.length) - 1) * 34 }]} pointerEvents="none" importantForAccessibility="no-hide-descendants" aria-hidden>
                        {pictures.slice(0, fanned).map((picture, index) => <View key={index} style={[styles.card, { left: index * 34 }]}><VersionPicture version={picture} heightPx={56} /></View>)}
                    </View>
                    <View style={styles.words}>
                        <Text variant="heading" emphasis="semiBold" style={styles.title}>{title}</Text>
                        <Text variant="body" style={styles.body}>{body}</Text>
                    </View>
                    <View style={styles.buttons}>
                        <View><TextLinkButton expanded={open} testID={`${testID}.see`} label={t(open ? 'visitorVersions.closePile' : 'visitorVersions.seeThem')} onPress={() => setOpen(!open)} /></View>
                        {action ? <RoundButton testID={`${testID}.act`} size="small" display="secondary" title={action.title} onPress={action.onPress} /> : null}
                    </View>
                </View>
            )}>
                <View style={styles.rows}>{children}</View>
            </ExpandableItem>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    pile: { borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset, paddingHorizontal: theme.space.s14, marginHorizontal: -theme.space.s14 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20, paddingVertical: theme.space.s14 },
    headPhone: { flexDirection: 'column', alignItems: 'stretch', gap: theme.space.s10 },
    fan: { height: 56 },
    card: { position: 'absolute', top: 0, width: 84, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.base },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    body: { color: theme.colors.text.secondary },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s16 },
    rows: { paddingBottom: theme.space.s8 },
}));
