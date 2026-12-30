import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CodeEditor } from '@/components/ui/code/editor/CodeEditor';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { PageEditorEntry } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

import { previewTrouble } from './PageChangeList';
import { partSelector, type PageEditorScreen } from './pageEditorScreen';

type Language = 'css' | 'script';
const CSS_HEIGHT_PX = 178;
const SCRIPT_HEIGHT_PX = 270;
const CODE_INSET_PX = 12;
/** What a first own rule looks like. Code, so the same in every language. */
const CSS_EXAMPLE = '.buy {\n  border-radius: 24px;\n}';
/** Said once while the App is open: whoever read it does not need it beside every script. */
let scriptToldThisVisit = false;

/** The page's own CSS and scripts of this version, for whoever would rather write them. */
export const PageCodePanel = React.memo(function PageCodePanel({ screen }: Readonly<{ screen: PageEditorScreen }>) {
    const { editor } = screen;
    const { theme } = useUnistyles();
    const css = editor.draft.entries.find((entry) => entry.payload.kind === 'css');
    const scripts = editor.draft.entries.filter((entry) => entry.payload.kind === 'script');
    const [language, setLanguage] = React.useState<Language>(!css && scripts.length > 0 ? 'script' : 'css');
    const [openId, setOpenId] = React.useState<string | null>(null);
    const [newScript, setNewScript] = React.useState(0);
    const [told, setTold] = React.useState(scriptToldThisVisit);
    const script = openId === null && newScript > 0 ? undefined : scripts.find((entry) => entry.id === openId) ?? scripts[0];
    const entry = language === 'css' ? css : script;
    const text = entry?.payload.kind === 'css' ? entry.payload.text : entry?.payload.kind === 'script' ? entry.payload.start : '';
    const write = (next: string) => {
        if (next === text) return;
        if (!next.trim()) { if (entry) editor.change({ kind: 'remove', id: entry.id }); return; }
        const id = screen.put(language === 'css' ? { kind: 'css', text: next } : { kind: 'script', start: next, cleanup: entry?.payload.kind === 'script' ? entry.payload.cleanup : '' },
            null, { ...(entry ? { id: entry.id } : {}), gesture: `code-${language}-${entry?.id ?? 'new'}` });
        if (language === 'script' && !entry) { setNewScript(0); setOpenId(id); }
    };
    const readOnly = editor.activeVersionId === 'today';
    return (
        <View testID="page-editor.code" style={styles.root}>
            <SegmentedTabBar<Language> testIDPrefix="page-editor.code" segmentSizing="equal" tabs={[{ id: 'css', label: t('pageEditor.css') }, { id: 'script', label: t('pageEditor.script') }]} activeTabId={language} onSelectTab={setLanguage} />
            {language === 'script' && scripts.length + (script ? 0 : 1) > 1 ? (
                <View style={styles.chips}>
                    {scripts.map((candidate, index) => <ScriptChip key={candidate.id} title={scriptName(candidate, index)} chosen={candidate === script} onPress={() => { setNewScript(0); setOpenId(candidate.id); }} />)}
                    {script ? null : <ScriptChip title={t('pageEditor.newScript')} chosen onPress={() => {}} />}
                </View>
            ) : null}
            <View style={{ height: language === 'css' ? CSS_HEIGHT_PX : SCRIPT_HEIGHT_PX }}>
                <CodeEditor key={`${language}-${entry?.id ?? `new-${newScript}`}`} testID="page-editor.code.field" resetKey={`${editor.activeVersionId}-${language}`} value={text} language={language === 'css' ? 'css' : 'javascript'}
                    readOnly={readOnly} showLineNumbers={false} wrapLines={false} contentPaddingVertical={CODE_INSET_PX} placeholder={language === 'css' ? CSS_EXAMPLE : undefined} accessibilityLabel={t(language === 'css' ? 'pageEditor.css' : 'pageEditor.script')} onChange={write} />
            </View>
            {entry ? <CodeState entry={entry} preview={editor.preview[entry.id]} /> : null}
            {language === 'css' && !readOnly ? <Text variant="body" style={styles.note}>
                {t('pageEditor.codeNote')}{editor.selectedPart ? <> {t('pageEditor.codePart')} <Text style={styles.selector}>{partSelector(editor.selectedPart)}</Text></> : null}
            </Text> : null}
            {language === 'script' ? <>
                {scripts.length > 0 && script && !readOnly ? <View style={styles.start}><RoundButton testID="page-editor.code.new" size="small" display="secondary" title={t('pageEditor.newScript')} leading={<Icon name="plus" size={16} color={theme.colors.text.primary} />}
                    onPress={() => { setOpenId(null); setNewScript((count) => count + 1); }} /></View> : null}
                {told ? null : <View style={styles.notice}>
                    <Icon name="info" size={16} color={theme.colors.text.secondary} />
                    <View style={styles.noticeBody}>
                        <Text variant="body" style={styles.noticeWords}>{t('pageEditor.scriptNotice')}</Text>
                        <TextLinkButton testID="page-editor.code.told" label={t('pageEditor.understood')} size="label" tone="strong" onPress={() => { scriptToldThisVisit = true; setTold(true); }} />
                    </View>
                </View>}
            </> : null}
        </View>
    );
});

function scriptName(entry: PageEditorEntry, index: number): string {
    return entry.partName ?? t('pageEditor.scriptNumber', { number: index + 1 });
}

function CodeState({ entry, preview }: Readonly<{ entry: PageEditorEntry; preview: React.ComponentProps<typeof PageCodePanel>['screen']['editor']['preview'][string] }>) {
    const { theme } = useUnistyles();
    const trouble = previewTrouble(preview);
    if (!trouble && (preview?.kind !== 'applied' || entry.hidden)) return null;
    const color = trouble ? theme.colors.state.warning.textForeground : theme.colors.text.secondary;
    return (
        <View style={styles.state} testID="page-editor.code.state">
            <Icon name={trouble ? 'warning-circle' : 'check-circle'} size={16} color={color} />
            <Text variant="body" style={[styles.stateWords, { color }]}>{trouble ?? t('pageEditor.codeRuns')}</Text>
        </View>
    );
}

function ScriptChip({ title, chosen, onPress }: Readonly<{ title: string; chosen: boolean; onPress: () => void }>) {
    return (
        <Pressable accessibilityRole="tab" accessibilityState={{ selected: chosen }} onPress={onPress} style={[styles.chip, chosen ? styles.chipChosen : null]}>
            <Text variant="body" emphasis={chosen ? 'medium' : 'regular'} style={chosen ? styles.chipWordsChosen : styles.chipWords} numberOfLines={1}>{title}</Text>
        </Pressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s12, padding: theme.space.s16 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6 },
    chip: { height: 28, justifyContent: 'center', paddingHorizontal: theme.space.s10, borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border.default, maxWidth: '100%' },
    chipChosen: { backgroundColor: theme.colors.surface.selected, borderColor: 'transparent' },
    chipWords: { color: theme.colors.text.secondary },
    chipWordsChosen: { color: theme.colors.text.primary },
    note: { color: theme.colors.text.secondary },
    selector: { ...Typography.mono(), fontSize: 12, color: theme.colors.text.primary },
    state: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    stateWords: { flex: 1 },
    start: { alignItems: 'flex-start' },
    notice: { flexDirection: 'row', gap: theme.space.s10, padding: theme.space.s12, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    noticeBody: { flex: 1, gap: theme.space.s6, alignItems: 'flex-start' },
    noticeWords: { color: theme.colors.text.secondary },
}));
