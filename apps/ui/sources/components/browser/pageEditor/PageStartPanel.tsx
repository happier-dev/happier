import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { PageEditorPartReference } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

import type { PageEditorScreen } from './pageEditorScreen';
import { PanelNote, PanelSection } from './PageEditorPanel';

const PAGE: PageEditorPartReference = { kind: 'box', tag: 'body', partName: null, target: { kind: 'selector', selector: 'body', matchCount: 1 } };

/** Nothing is pressed yet: what to do, and what can be put on the page. */
export const PageStartPanel = React.memo(function PageStartPanel({ screen }: Readonly<{ screen: PageEditorScreen }>) {
    if (screen.placing) {
        return (
            <PanelNote icon="cursor" title={t('pageEditor.placeTitle')} body={t('pageEditor.placeBody')}>
                <View style={styles.cancel}><RoundButton testID="page-editor.place-cancel" size="small" display="secondary" title={t('common.cancel')} onPress={() => screen.place(null)} /></View>
            </PanelNote>
        );
    }
    const line = () => {
        screen.put({ kind: 'insert', target: PAGE.target, position: 'prepend', part: { kind: 'box', text: t('pageEditor.newLine') } }, PAGE);
        screen.showTab('changes');
    };
    return (
        <>
            <PanelNote icon="cursor" title={t('pageEditor.emptyTitle')} body={t('pageEditor.emptyBody')} />
            <PanelSection title={t('pageEditor.addTitle')}>
                <View style={styles.tiles}>
                    <Tile testID="page-editor.add.line" icon="minus" title={t('pageEditor.addLine')} wide onPress={line} />
                    <Tile testID="page-editor.add.text" icon="text-t" title={t('pageEditor.addText')} onPress={() => screen.place({ kind: 'text', text: t('pageEditor.newText') })} />
                    <Tile testID="page-editor.add.button" icon="square" title={t('pageEditor.addButton')} onPress={() => screen.place({ kind: 'button', text: t('pageEditor.newButton') })} />
                    {/* These need real numbers and a little code, so an agent makes them from a sentence the person can change first. */}
                    <Tile testID="page-editor.add.watchers" icon="eye" title={t('pageEditor.addWatchers')} onPress={() => screen.setWish(t('pageEditor.watchersWish'))} />
                    <Tile testID="page-editor.add.gift" icon="heart" title={t('pageEditor.addGift')} onPress={() => screen.setWish(t('pageEditor.giftWish'))} />
                </View>
            </PanelSection>
        </>
    );
});

function Tile({ testID, icon, title, wide, onPress }: Readonly<{ testID: string; icon: IconName; title: string; wide?: boolean; onPress: () => void }>) {
    const { theme } = useUnistyles();
    return (
        <Pressable testID={testID} accessibilityRole="button" onPress={onPress} style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [styles.tile, wide ? styles.wide : null, hovered || pressed ? styles.tileHover : null]}>
            <Icon name={icon} size={18} color={theme.colors.text.secondary} />
            <Text variant="body" emphasis="medium" style={styles.tileTitle} numberOfLines={2}>{title}</Text>
        </Pressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    cancel: { marginTop: theme.space.s10 },
    tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    tile: { flexGrow: 1, flexBasis: '45%', minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 11, paddingVertical: theme.space.s4, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    wide: { flexBasis: '100%' },
    tileHover: { backgroundColor: theme.colors.surface.selected },
    tileTitle: { flex: 1, color: theme.colors.text.primary, lineHeight: 16 },
}));
