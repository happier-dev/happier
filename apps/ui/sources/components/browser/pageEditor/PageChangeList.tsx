import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useHomeAccountDisplayName } from '@/components/account/useHomeAccountProfiles';
import { AdviserMark } from '@/components/questions/askSomebody/AdviserMark';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import type { PageEditor, PageEditorEntry, PageEditorPayload, PageEditorPreviewResult } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

import { changeLineWords } from './changeWords';
import { pageChangeLines, type PageChangeLine } from './pageChangeLines';
import { partKindWords, partTitle } from './pageEditorScreen';

/** Every change of one version, line by line. With an editor each line can be left out or undone alone; without one it only reads. */
export const PageChangeList = React.memo(function PageChangeList({ entries, editor, serverId }: Readonly<{
    entries?: readonly PageEditorEntry[];
    editor?: Pick<PageEditor, 'draft' | 'change' | 'preview'>;
    /** The Home whose people wrote the draft. */
    serverId?: string;
}>) {
    const { theme } = useUnistyles();
    const shown = entries ?? editor?.draft.entries;
    const lines = React.useMemo(() => pageChangeLines(shown ?? []), [shown]);
    const previews = lines.flatMap((line) => line.entries).filter((entry) => !entry.hidden).map((entry) => editor?.preview[entry.id]?.kind);
    const wrong = previews.includes('policyBlocked') ? t('pageEditor.scriptsTakenBack') : previews.includes('partNotFound') ? t('pageEditor.noSuchPart') : null;
    return (
        <View testID="page-changes">
            <View accessibilityRole="list">
                {lines.map((line, index) => <ChangeRow key={line.id} line={line} divided={index > 0} change={editor?.change} serverId={serverId} preview={line.entries.map((entry) => editor?.preview[entry.id]).find((preview) => previewTrouble(preview) !== null)} />)}
            </View>
            {wrong ? <View testID="page-changes.wrong" style={styles.wrong} accessibilityLiveRegion="polite"><Icon name="warning-circle" size={16} color={theme.colors.state.warning.textForeground} /><Text variant="body" style={styles.wrongWords}>{wrong}</Text></View> : null}
        </View>
    );
});

const ChangeRow = React.memo(function ChangeRow({ line, divided, change, serverId, preview }: Readonly<{ line: PageChangeLine; divided: boolean; change?: PageEditor['change']; serverId?: string; preview?: PageEditorPreviewResult }>) {
    const { theme } = useUnistyles();
    const [entry] = line.entries;
    const [hovered, setHovered] = React.useState(false);
    const { payload } = entry;
    const name = payload.kind === 'script' ? entry.partName ?? t('pageEditor.ownScript') : payload.kind === 'css' ? t('pageEditor.ownCss')
        : payload.kind === 'insert' ? partKindWords(payload.part.kind) : partTitle({ kind: entry.partKind, partName: entry.partName });
    const trouble = previewTrouble(preview);
    return (
        <Pressable testID={`page-change.${entry.id}`} accessible={false} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)} style={[styles.row, change ? null : styles.rowRead, divided ? styles.divided : null, hovered && change ? styles.rowHover : null]}>
            <View style={[styles.glyph, entry.hidden ? styles.out : null]}><Icon name={changeIcon(entry.payload)} size={16} color={trouble ? theme.colors.state.warning.textForeground : theme.colors.text.secondary} /></View>
            <View style={[styles.words, entry.hidden ? styles.out : null]}>
                <Text variant="body" emphasis="medium" style={styles.name} numberOfLines={1}>{name}</Text>
                <Text variant="meta" style={[styles.what, trouble ? styles.trouble : null]} numberOfLines={2}>
                    {[trouble ?? changeLineWords(line.entries), entry.device === 'both' ? null : t(entry.device === 'phones' ? 'pageEditor.phones' : 'pageEditor.computers')].filter(Boolean).join(' · ')}
                </Text>
            </View>
            <View style={styles.tools}>
                {entry.by.kind === 'agent' ? <View accessible accessibilityLabel={t('pageEditor.byAgent')} style={styles.by}><AgentMarkGlyph agentId={entry.by.agentId} size={14} /></View>
                    : serverId && entry.by.accountId ? <ByPerson serverId={serverId} accountId={entry.by.accountId} /> : null}
                {change ? <>
                    <IconButton testID={`page-change.${entry.id}.hide`} variant="plain" size={28} iconSize={16} iconName={entry.hidden ? 'eye-slash' : 'eye'} accessibilityLabel={t(entry.hidden ? 'pageEditor.putBack' : 'pageEditor.leaveOut')} onPress={() => change({ kind: 'group', commands: line.entries.map(({ id }) => ({ kind: 'setHidden', entryId: id, hidden: !entry.hidden })) })} />
                    <IconButton testID={`page-change.${entry.id}.undo`} variant="plain" size={28} iconSize={16} iconName="arrow-arc-left" accessibilityLabel={t('pageEditor.undoThis')} onPress={() => change({ kind: 'group', commands: line.entries.map(({ id }) => ({ kind: 'undo', id })) })} />
                </> : null}
            </View>
        </Pressable>
    );
});

function ByPerson({ serverId, accountId }: Readonly<{ serverId: string; accountId: string }>) {
    const name = useHomeAccountDisplayName(serverId, accountId);
    return <View accessible={name !== null} accessibilityLabel={name ?? undefined} style={styles.by}><AdviserMark person serverId={serverId} accountId={accountId} size={18} /></View>;
}

export function previewTrouble(preview: PageEditorPreviewResult | undefined): string | null {
    switch (preview?.kind) {
        case 'scriptError': return t('pageEditor.scriptError');
        case 'partNotFound': return t('pageEditor.partNotFound');
        case 'policyBlocked': return t('pageEditor.policyBlocked');
        case 'unsupportedEdit': return t('pageEditor.unsupportedEdit');
        default: return null;
    }
}

function changeIcon(payload: PageEditorPayload): IconName {
    switch (payload.kind) {
        case 'text': return 'text-t';
        case 'style': return 'palette';
        case 'css': return 'code';
        case 'script': return 'lightning';
        case 'image': return 'image';
        case 'link': return 'link';
        case 'hidden': return payload.hidden ? 'eye-slash' : 'eye';
        case 'move': return 'arrows-down-up';
        case 'insert': return 'plus';
        case 'event': return 'cursor';
    }
}

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 52, paddingLeft: theme.space.s16, paddingRight: theme.space.s8, paddingVertical: theme.space.s4 },
    // Read on a page of its own: it stands on that page's edge.
    rowRead: { paddingLeft: 0, paddingRight: 0 },
    divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    rowHover: { backgroundColor: theme.colors.surface.inset },
    glyph: { width: 16, alignItems: 'center', justifyContent: 'center' },
    out: { opacity: 0.45 },
    words: { flex: 1, minWidth: 0, gap: 1 },
    name: { color: theme.colors.text.primary },
    what: { color: theme.colors.text.secondary },
    trouble: { color: theme.colors.state.warning.textForeground },
    wrong: { flexDirection: 'row', gap: 9, marginTop: theme.space.s12, marginHorizontal: theme.space.s16, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s10, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.state.warning.background },
    wrongWords: { flex: 1, color: theme.colors.state.warning.textForeground },
    tools: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s2 },
    by: { width: 24, alignItems: 'center' },
}));
