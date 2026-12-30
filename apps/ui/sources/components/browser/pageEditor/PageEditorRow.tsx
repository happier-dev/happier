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

import { publishStateWords } from './publishWords';
import type { PageEditorMode } from './usePageEditorHost';

const MOST_VERSIONS = 4;

type Props = Readonly<{
    editor: PageEditor;
    /** `count`: the person points at what visitors do, and nothing on the page changes. */
    mode: Exclude<PageEditorMode, 'look'>;
    onPublish: () => void;
    onClose: () => void;
}>;

/** Today's page beside the versions made so far, and one more. */
export function PageEditorVersions({ editor, fixed = false }: Readonly<{ editor: PageEditor; fixed?: boolean }>) {
    const tabs = React.useMemo(() => [{ id: 'today' as PageEditorSelection, label: t('pageEditor.today') },
        ...editor.versions.map((version) => ({ id: version.id as PageEditorSelection, label: version.id.toUpperCase() }))], [editor.versions]);
    return (
        <View style={styles.versions}>
            <SegmentedTabBar testIDPrefix="page-editor.version" segmentSizing="content" tabs={tabs} activeTabId={editor.activeVersionId} onSelectTab={editor.selectVersion} />
            {!fixed && editor.versions.length < MOST_VERSIONS ? <IconButton testID="page-editor.add-version" variant="plain" iconName="plus" accessibilityLabel={t('pageEditor.addVersion')} onPress={editor.addVersion} /> : null}
        </View>
    );
}

/** Under the address: today's page beside your versions, the way back, and who sees it. */
export const PageEditorRow = React.memo(function PageEditorRow({ editor, mode, onPublish, onClose }: Props) {
    const count = mode === 'count';
    return (
        <View testID="page-editor.row" style={styles.row}>
            {count && editor.versions.length === 0 ? null : <PageEditorVersions editor={editor} fixed={count} />}
            {count ? null : <>
                <View style={styles.history}>
                    <PageEditorHistory editor={editor} />
                    <HoldToday editor={editor} />
                </View>
            </>}
            <View style={styles.grow} />
            {count ? <Fact icon="cursor" text={t('pageEditor.countMode')} /> : <PageEditorAudienceFact editor={editor} />}
            {count ? <RoundButton testID="page-editor.done" size="normal" display="secondary" title={t('pageEditor.done')} onPress={onClose} /> : <>
                <PublishButton editor={editor} onPress={onPublish} />
                <IconButton testID="page-editor.close" variant="plain" iconName="x" accessibilityLabel={t('pageEditor.close')} onPress={onClose} />
            </>}
        </View>
    );
});

/** A phone keeps the address, the way back and Publish in one row; who sees it stands under them. Counting changes nothing, so nothing is said. */
export const PageEditorPhoneBar = React.memo(function PageEditorPhoneBar({ editor, mode, address, onPublish, onClose }: Props & Readonly<{ address: React.ReactNode }>) {
    const count = mode === 'count';
    return (
        <View testID="page-editor.row" style={styles.phone}>
            <View style={styles.phoneRow}>
                <IconButton testID="page-editor.close" variant="plain" iconName="arrow-left" accessibilityLabel={t(count ? 'pageEditor.done' : 'pageEditor.close')} onPress={onClose} />
                <View style={styles.address}>{address}</View>
                {count ? null : <><PageEditorHistory editor={editor} undoOnly /><PublishButton editor={editor} phone onPress={onPublish} /></>}
            </View>
            {count ? null : <View style={styles.phoneFact}><PageEditorAudienceFact editor={editor} /></View>}
        </View>
    );
});

function PublishButton({ editor, phone = false, onPress }: Readonly<{ editor: PageEditor; phone?: boolean; onPress: () => void }>) {
    const { publishState } = editor;
    const empty = editor.activeVersionId === 'today' || editor.draft.entries.length === 0;
    return <RoundButton testID="page-editor.publish" size="normal" title={t(publishState === 'never' || phone ? 'pageEditor.publish' : 'pageEditor.publishChange')} disabled={empty || (publishState !== 'never' && !publishState.changedSince)} onPress={onPress} />;
}

function PageEditorHistory({ editor, undoOnly = false }: Readonly<{ editor: PageEditor; undoOnly?: boolean }>) {
    return <>
        <IconButton testID="page-editor.undo" variant="plain" iconName="arrow-arc-left" accessibilityLabel={t('pageEditor.undo')} disabled={!editor.canUndo} onPress={() => editor.change({ kind: 'undoLast' })} />
        {undoOnly ? null : <IconButton testID="page-editor.redo" variant="plain" iconName="arrow-arc-right" accessibilityLabel={t('pageEditor.redo')} disabled={!editor.canRedo} onPress={() => editor.change({ kind: 'redo' })} />}
    </>;
}

/** Held down it shows today's page; let go and the changes are back. */
export function HoldToday({ editor }: Readonly<{ editor: PageEditor }>) {
    const shown = React.useRef(false);
    const show = (held: boolean) => { if (shown.current !== held) { shown.current = held; editor.showToday(held); } };
    const latest = React.useRef(show);
    latest.current = show;
    React.useEffect(() => () => latest.current(false), []);
    return <IconButton testID="page-editor.hold-today" variant="plain" iconName="square-split-horizontal" accessibilityLabel={t('pageEditor.holdToday')} disabled={editor.activeVersionId === 'today' || editor.draft.entries.length === 0}
        onPress={() => {}} onPressIn={() => show(true)} onPressOut={() => show(false)} />;
}

function PageEditorAudienceFact({ editor }: Readonly<{ editor: PageEditor }>) {
    const words = publishStateWords(editor.publishState);
    return <Fact icon={editor.publishState === 'never' ? 'eye' : 'users'} text={words} />;
}

function Fact({ icon, text }: Readonly<{ icon: 'eye' | 'users' | 'cursor'; text: string }>) {
    const { theme } = useUnistyles();
    return (
        <View testID="page-editor.fact" style={styles.fact}>
            <Icon name={icon} size={16} color={theme.colors.text.secondary} />
            <Text variant="body" style={styles.factWords} numberOfLines={1}>{text}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, height: 48, paddingHorizontal: theme.space.s12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    history: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s2, marginLeft: theme.space.s4 },
    versions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    grow: { flex: 1 },
    fact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 1, marginRight: theme.space.s12 },
    factWords: { color: theme.colors.text.secondary, flexShrink: 1 },
    phone: { backgroundColor: theme.colors.surface.base, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default, paddingBottom: theme.space.s8, gap: theme.space.s6 },
    phoneRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s12, paddingTop: theme.space.s6 },
    address: { flex: 1, minWidth: 0 },
    phoneFact: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space.s8 },
}));
