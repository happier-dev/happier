import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { HoldToday, PageEditorVersions } from './PageEditorRow';
import { pageChangeLines } from './pageChangeLines';
import type { PageEditorScreen } from './pageEditorScreen';
import { PageEditorSay, type PageEditorSayControl } from './PageEditorStage';

/** A phone keeps the page in sight: the words to an agent and the versions stand below it, everything else is one press up. */
export const PageEditorFoot = React.memo(function PageEditorFoot({ screen, say }: Readonly<{ screen: PageEditorScreen; say: PageEditorSayControl | null }>) {
    const { editor, showTab } = screen;
    const { entries } = editor.draft;
    const count = React.useMemo(() => pageChangeLines(entries).length, [entries]);
    return (
        <View testID="page-editor.foot" style={styles.foot}>
            {say ? <PageEditorSay screen={screen} say={say} phone /> : null}
            <View style={styles.row}>
                <PageEditorVersions editor={editor} />
                <View style={styles.grow} />
                <HoldToday editor={editor} />
                <RoundButton testID="page-editor.foot.open" size="normal" display="secondary" onPress={() => showTab(count > 0 && !editor.selectedPart ? 'changes' : 'change')}
                    title={count > 0 ? t('pageEditor.changesCount', { count, number: formatWithCachedNumberFormatter(count) }) : t('pageEditor.changeIt')} />
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    foot: { gap: theme.space.s8, padding: theme.space.s12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    grow: { flex: 1 },
}));
