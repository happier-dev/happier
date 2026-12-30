import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import type { PageEditor, PageEditorSelection } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

import type { OpenPageEditorRequest } from './openPageEditor';

type Look = NonNullable<OpenPageEditorRequest['look']>;
type Props = Readonly<{ editor: Pick<PageEditor, 'activeVersionId' | 'selectVersion'>; look: Look }>;

/** Who gets the new page beside who doesn't; a press shows the page as they get it. */
function SeenAs({ editor, look, phone }: Props & Readonly<{ phone?: boolean }>) {
    const { versionId, us, names, share } = look;
    const tabs = [
        { id: versionId as PageEditorSelection, label: share > 0 ? t('pageEditor.oneOf', { count: share }) : [...(us ? [t('visitorVersions.us')] : []), ...names].join(', ') },
        { id: 'today' as PageEditorSelection, label: share > 0 ? t('pageEditor.oneOf', { count: 100 - share }) : t('pageEditor.visitorOutside') },
    ];
    return <SegmentedTabBar testIDPrefix="page-look.as" accessibilityLabel={t('pageEditor.seenAs')} segmentSizing={phone ? 'equal' : 'content'} tabs={tabs} activeTabId={editor.activeVersionId} onSelectTab={editor.selectVersion} />;
}

function Fact({ editor, phone }: Pick<Props, 'editor'> & Readonly<{ phone?: boolean }>) {
    const { theme } = useUnistyles();
    return (
        <View testID="page-look.fact" style={styles.fact} accessibilityLiveRegion="polite">
            <Icon name="eye" size={16} color={theme.colors.text.secondary} />
            <Text variant={phone ? 'meta' : 'body'} style={styles.words} numberOfLines={phone ? 2 : 1}>{t(editor.activeVersionId === 'today' ? 'pageEditor.todaysSecret' : 'pageEditor.pictureNew')}</Text>
        </View>
    );
}

/** The live page as different people get it: under the address on a computer, around it on a phone. */
export function PageLookBar({ editor, look, phone, address, onBack }: Props & Readonly<{ phone: boolean; address: React.ReactNode; onBack: () => void }>) {
    if (phone) {
        return (
            <View testID="page-look" style={styles.phone}>
                <View style={styles.phoneRow}>
                    <IconButton testID="page-look.back" variant="plain" iconName="arrow-left" accessibilityLabel={t('pageEditor.backToFlag')} onPress={onBack} />
                    <View style={styles.address}>{address}</View>
                </View>
                <View style={styles.phoneFact}><Fact editor={editor} phone /></View>
            </View>
        );
    }
    return (
        <View testID="page-look" style={styles.row}>
            <Text variant="body" style={styles.words}>{t('pageEditor.seenAs')}</Text>
            <SeenAs editor={editor} look={look} />
            <View style={styles.grow} />
            <Fact editor={editor} />
            <RoundButton testID="page-look.back" size="normal" display="secondary" title={t('pageEditor.backToFlag')} onPress={onBack} />
        </View>
    );
}

/** Below the page on a phone, where the thumb is. */
export function PageLookFoot(props: Props) {
    return <View style={styles.foot}><SeenAs {...props} phone /></View>;
}

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, height: 48, paddingHorizontal: theme.space.s12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    grow: { flex: 1 },
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1 },
    words: { color: theme.colors.text.secondary, flexShrink: 1 },
    phone: { backgroundColor: theme.colors.surface.base, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default, paddingBottom: theme.space.s8, gap: theme.space.s6 },
    phoneRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s12, paddingTop: theme.space.s6 },
    address: { flex: 1, minWidth: 0 },
    phoneFact: { alignItems: 'center', paddingHorizontal: theme.space.s16 },
    foot: { padding: theme.space.s12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
}));
