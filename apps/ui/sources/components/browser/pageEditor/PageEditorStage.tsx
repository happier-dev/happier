import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { PrimaryCircleIconButton } from '@/components/ui/buttons/PrimaryCircleIconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { MultiTextInput, type OnKeyPressCallback } from '@/components/ui/forms/MultiTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { resolveAgentInputPanelStyle } from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { shadowLevelStyle } from '@/shadowElevation';
import type { PageEditorPart, PageEditorRectStore } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

import { eventTries, partTitle, partWords, type PageEditorScreen } from './pageEditorScreen';
import { PAGE_PART_INK } from './pagePartInk';

const LABEL_HEIGHT_PX = 22;
const OUTLINE_GAP_PX = 4;
const COUNT_GAP_PX = 6;
/** A part this high is a picture or a whole box; what it is called stands inside it. */
const TALL_PART_PX = 160;

export type PageEditorSayControl = Readonly<{
    /** Who answers here: the person's ordinary choice for a new Session. */
    agentId: string | null;
    agentName: string;
    send: (text: string) => Promise<boolean>;
    stop: (() => void) | null;
    openSession: (() => void) | null;
}>;

/** Over the live page: which part is meant, and a place to say in words what should be different. */
export const PageEditorStage = React.memo(function PageEditorStage({ screen, say, counted }: Readonly<{
    screen: PageEditorScreen;
    /** Absent while the person only points at what is counted, and on a phone, where it stands below the page. */
    say: PageEditorSayControl | null;
    /** The person points at what is counted: the page says what is meant, what a try counted, and what is counted already. */
    counted?: (part: PageEditorPart) => Readonly<{ name: string }> | null;
}>) {
    const { editor } = screen;
    return (
        <View testID="page-editor.stage" style={styles.stage} pointerEvents="box-none">
            <PartOutline store={editor.hoverRect} count={counted !== undefined} />
            {counted ? <PartOutline store={editor.selectedRect} count {...(editor.selectedPart ? countTag(editor.selectedPart, eventTries(editor), counted(editor.selectedPart)) : { label: null })} />
                : <PartOutline store={editor.selectedRect} label={editor.selectedPart ? partTitle(editor.selectedPart) : null} />}
            {say ? <View style={styles.say} pointerEvents="box-none"><PageEditorSay screen={screen} say={say} /></View> : null}
        </View>
    );
});

function countTag(part: PageEditorPart, tries: number, already: Readonly<{ name: string }> | null): Readonly<{ label: string; done?: boolean; beside?: boolean }> {
    const beside = part.kind === 'link';
    if (tries > 0) return { label: t('pageEditor.countedNow', { count: tries }), done: true, beside };
    return already ? { label: t('pageEditor.countedHere', { name: already.name }), done: true, beside } : { label: partWords(part), beside };
}

/** What came back, and what should be different next. */
export function PageEditorSay({ screen, say, phone = false }: Readonly<{ screen: PageEditorScreen; say: PageEditorSayControl; phone?: boolean }>) {
    return <>
        <PageEditorAnswer screen={screen} say={say} phone={phone} />
        {screen.editor.agentTurn?.state === 'working' ? <PageEditorWorking screen={screen} say={say} phone={phone} /> : <>
            <PageEditorIdeas screen={screen} say={say} phone={phone} />
            <PageEditorComposer screen={screen} say={say} phone={phone} />
        </>}
    </>;
}

const IDEAS = [['pageEditor.ideaWarmer', 'pageEditor.ideaWarmerWish'], ['pageEditor.addWatchers', 'pageEditor.watchersWish'], ['pageEditor.ideaPhone', 'pageEditor.ideaPhoneWish']] as const;
const PHONE_IDEAS = 2;

/** A page nobody changed yet: what can be said, one press each. They leave with the first word or the first change. */
function PageEditorIdeas({ screen, say, phone }: Readonly<{ screen: PageEditorScreen; say: PageEditorSayControl; phone: boolean }>) {
    const { editor, wish } = screen;
    const [sent, setSent] = React.useState(false);
    if (sent || wish.trim() || editor.selectedPart || editor.agentTurn || editor.draft.entries.length > 0 || editor.activeVersionId === 'today') return null;
    return (
        <View testID="page-editor.ideas" style={[styles.ideas, phone ? styles.ideasPhone : null]}>
            {IDEAS.slice(0, phone ? PHONE_IDEAS : IDEAS.length).map(([label, words]) => (
                <Pressable key={label} testID={`page-editor.idea.${label}`} accessibilityRole="button" onPress={() => { setSent(true); void say.send(t(words)).then((accepted) => { if (!accepted) setSent(false); }); }}
                    style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [styles.idea, phone ? styles.ideaPhone : null, hovered || pressed ? styles.ideaHover : null]}>
                    <Text variant="body" emphasis="medium" style={styles.ideaWords} numberOfLines={1}>{t(label)}</Text>
                </Pressable>
            ))}
        </View>
    );
}

/** While the agent changes the page nothing else is asked for: what it does now, and the way to end it. */
function PageEditorWorking({ screen, say, phone }: Readonly<{ screen: PageEditorScreen; say: PageEditorSayControl; phone: boolean }>) {
    const { theme } = useUnistyles();
    return (
        <View testID="page-editor.working" accessibilityLiveRegion="polite" style={[phone ? null : styles.card, styles.answer]}>
            <ActivitySpinner size="small" color={theme.colors.text.secondary} />
            <Text variant="body" emphasis="medium" style={styles.answerWords} numberOfLines={2}>{screen.editor.agentTurn?.currentStep ?? t('pageEditor.working', { agent: say.agentName })}</Text>
            {say.stop ? <View style={styles.link}><TextLinkButton testID="page-editor.composer.stop" label={t('pageEditor.stop')} size="meta" onPress={say.stop} /></View> : null}
        </View>
    );
}

/** Drawn from the page's own geometry; it moves without drawing the editor again. */
function PartOutline({ store, label, count = false, done = false, beside = false }: Readonly<{ store: PageEditorRectStore; label?: string | null; count?: boolean; done?: boolean; beside?: boolean }>) {
    const rect = React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
    if (!rect) return null;
    const chosen = label !== undefined;
    const gap = count ? COUNT_GAP_PX : OUTLINE_GAP_PX;
    const above = rect.y >= LABEL_HEIGHT_PX + gap * 2 && !(count && rect.height > TALL_PART_PX);
    return (
        <View pointerEvents="none" testID={chosen ? 'page-editor.selected' : 'page-editor.hovered'}
            style={[styles.outline, count ? styles.outlineCount : null, chosen ? null : count ? styles.outlineHoverCount : styles.outlineHover, { left: rect.x - gap, top: rect.y - gap, width: rect.width + gap * 2, height: rect.height + gap * 2 }]}>
            {label ? <View style={[styles.tag, count ? styles.tagCount : null, beside ? styles.tagBeside : above ? styles.tagAbove : count ? styles.tagInsideCount : styles.tagInside]}>
                {done ? <Icon name="check" size={12} color={PAGE_PART_INK.words} /> : null}
                <Text variant="meta" emphasis="semiBold" style={styles.tagWords} numberOfLines={1}>{label}</Text>
            </View> : null}
        </View>
    );
}

/** What came back stands beside the page until it is put away: the page shows it, the card says it. */
function PageEditorAnswer({ screen, say, phone }: Readonly<{ screen: PageEditorScreen; say: PageEditorSayControl; phone: boolean }>) {
    const { theme } = useUnistyles();
    const turn = screen.editor.agentTurn;
    const [closed, setClosed] = React.useState<string | null>(null);
    if (!turn || turn.state === 'working' || closed === turn.turnId || !(turn.answer || turn.state === 'needsCode')) return null;
    const changed = screen.editor.draft.entries.some((entry) => entry.by.kind === 'agent' && entry.by.turnId === turn.turnId);
    return (
        <View testID="page-editor.answer" style={[phone ? null : styles.card, styles.answer]}>
            <AgentMarkGlyph agentId={turn.agentId} size={16} />
            <Text variant="body" style={styles.answerWords}>{turn.answer ?? t('pageEditor.needsCode')}</Text>
            {changed ? <View style={styles.link}><TextLinkButton testID="page-editor.undo-turn" label={t('pageEditor.undoAll')} size="meta" onPress={() => screen.editor.change({ kind: 'undoAgentTurn', turnId: turn.turnId })} /></View>
                : turn.state === 'needsCode' && say.openSession ? <View style={styles.link}><TextLinkButton testID="page-editor.open-session" label={t('pageEditor.openSession')} size="meta" onPress={say.openSession} /></View> : null}
            <IconButton testID="page-editor.answer.close" variant="plain" size={28} iconName="x" iconSize={16} accessibilityLabel={t('common.close')} onPress={() => setClosed(turn.turnId)} />
        </View>
    );
}

function PageEditorComposer({ screen, say, phone }: Readonly<{ screen: PageEditorScreen; say: PageEditorSayControl; phone: boolean }>) {
    const { theme } = useUnistyles();
    const panel = React.useMemo(() => resolveAgentInputPanelStyle(theme), [theme]);
    const [sending, setSending] = React.useState(false);
    const { editor, wish, setWish } = screen;
    const part = editor.selectedPart;
    const ready = wish.trim().length > 0 && !sending;
    const send = async () => {
        if (!ready) return;
        setSending(true);
        try { if (await say.send(wish.trim())) setWish(''); } finally { setSending(false); }
    };
    const onKeyPress: OnKeyPressCallback = (event) => {
        if (event.key !== 'Enter' || event.shiftKey || Platform.OS !== 'web' || phone) return false;
        void send();
        return true;
    };
    return (
        <View testID="page-editor.composer" style={[panel, phone ? styles.framed : styles.card, styles.composer]}>
            {part ? (
                <View style={styles.chips}><View style={styles.chip}>
                    <Icon name="cursor" size={14} color={theme.colors.text.secondary} />
                    <Text variant="body" emphasis="medium" style={styles.chipWords} numberOfLines={1}>{partTitle(part)}</Text>
                    <IconButton testID="page-editor.composer.part-off" variant="plain" size={22} iconName="x" iconSize={12} accessibilityLabel={t('pageEditor.letGo')} onPress={editor.clearSelection} />
                </View></View>
            ) : null}
            <MultiTextInput testID="page-editor.composer.input" value={wish} onChangeText={setWish} onKeyPress={onKeyPress} editable={!sending} maxHeight={120} paddingTop={theme.space.s4} paddingBottom={theme.space.s4}
                paddingLeft={theme.space.s6} paddingRight={theme.space.s6} textStyle={styles.input as never} placeholderTextColor={theme.colors.text.secondary}
                placeholder={t(part ? 'pageEditor.sayPart' : 'pageEditor.say')} accessibilityLabel={t(part ? 'pageEditor.sayPart' : 'pageEditor.say')} />
            <View style={styles.rail}>
                <AgentMarkGlyph agentId={say.agentId} size={16} />
                <Text variant="body" style={styles.agent} numberOfLines={1}>{say.agentName}</Text>
                <PrimaryCircleIconButton testID="page-editor.composer.send" active={ready} disabled={!ready} loading={sending} accessibilityLabel={t('pageEditor.send')} onPress={() => void send()}><Icon name="arrow-up" size={16} color={ready ? theme.colors.button.primary.tint : theme.colors.text.secondary} /></PrimaryCircleIconButton>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    stage: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
    outline: { position: 'absolute', borderWidth: 2, borderColor: PAGE_PART_INK.frame, borderRadius: theme.borderRadius.md },
    outlineHover: { borderWidth: 1, opacity: 0.7 },
    tag: { position: 'absolute', left: -2, height: LABEL_HEIGHT_PX, justifyContent: 'center', paddingHorizontal: theme.space.s8, borderRadius: theme.borderRadius.sm, backgroundColor: PAGE_PART_INK.frame, maxWidth: 220 },
    tagAbove: { top: -LABEL_HEIGHT_PX - 4 },
    tagInside: { top: 2, left: 2 },
    outlineCount: { borderRadius: 12, backgroundColor: PAGE_PART_INK.wash },
    outlineHoverCount: { opacity: 0.85 },
    tagCount: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, height: 24, borderRadius: 7, maxWidth: 260 },
    tagBeside: { left: '100%', top: '50%', marginLeft: theme.space.s6, marginTop: -12 },
    tagInsideCount: { top: 12, left: 12 },
    tagWords: { color: PAGE_PART_INK.words },
    say: { position: 'absolute', left: theme.space.s16, right: theme.space.s16, bottom: 18, alignItems: 'center', gap: theme.space.s8 },
    ideas: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: theme.space.s6, marginBottom: theme.space.s2 },
    ideasPhone: { flexWrap: 'nowrap' },
    idea: { height: 32, justifyContent: 'center', paddingHorizontal: theme.space.s14, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill, ...shadowLevelStyle(theme.colors.shadowLevels[2]) },
    ideaPhone: { flex: 1, alignItems: 'center', paddingHorizontal: theme.space.s8, shadowOpacity: 0, boxShadow: 'none' },
    ideaHover: { backgroundColor: theme.colors.surface.selected },
    ideaWords: { color: theme.colors.text.primary },
    card: { width: '100%', maxWidth: 620, ...shadowLevelStyle(theme.colors.shadowLevels[4]) },
    answer: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingLeft: theme.space.s16, paddingRight: theme.space.s8, paddingVertical: theme.space.s8, minHeight: 48, borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
    answerWords: { flex: 1, color: theme.colors.text.primary },
    link: { justifyContent: 'center' },
    framed: { borderWidth: 1, borderColor: theme.colors.border.default },
    composer: { backgroundColor: theme.colors.edge.cardFill, gap: theme.space.s4, paddingHorizontal: theme.space.s10, paddingTop: theme.space.s12, paddingBottom: theme.space.s10, borderRadius: 14 },
    chips: { flexDirection: 'row', paddingBottom: theme.space.s4 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, height: 28, paddingLeft: theme.space.s10, paddingRight: theme.space.s4, borderRadius: 14, borderWidth: 1, borderColor: theme.colors.border.default, maxWidth: '100%' },
    chipWords: { flexShrink: 1, color: theme.colors.text.primary },
    input: { ...Typography.variant('reading'), color: theme.colors.text.primary },
    rail: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 32, paddingLeft: theme.space.s6 },
    agent: { flex: 1, color: theme.colors.text.secondary },
}));
