import * as React from 'react';
import { Platform, Pressable, StyleSheet as NativeStyleSheet, TextInput as NativeTextInput, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';

import { AtmosphereComposerPresented, useAtmosphereComposerText } from '@/components/atmosphere/atmosphereStage';
import { AtmosphereBandBoundary, useAtmosphereBandBoundary } from '@/components/atmosphere/atmosphereBandBoundary';
import { resolveNewSessionOutcomeSlotStyle } from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { AgentInputNewSessionRestingBox, useNewSessionRestingTextMaxHeight } from '@/components/sessions/agentInput/components/AgentInputNewSessionRestingBox';
import { ComposerBannerCollapseProvider } from '@/components/sessions/composerBanners/ComposerBannerCollapseProvider';
import { NewSessionScreenEntry } from '@/components/sessions/new/NewSessionScreenEntry';
import { useNewSessionDraftDockPresentation } from '@/components/sessions/new/hooks/useNewSessionDraftPresentation';
import { focusNewSessionComposerWhenPresented, registerHomeNewSessionComposerFocus } from '@/components/sessions/new/navigation/newSessionComposerFocus';
import { NewSessionEmbeddedHostProvider } from '@/components/sessions/new/navigation/newSessionHost';
import { useNewSessionEmbeddedHostState } from '@/components/sessions/new/navigation/useNewSessionEmbeddedHostState';
import { useNewSessionShellHost } from '@/components/sessions/new/navigation/newSessionEntry';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text, TextInput } from '@/components/ui/text/Text';
import { useComposerFieldTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { rememberOrdinaryNewSessionDraftId } from '@/sync/domains/state/newSessionTargetUiState';
import { writeNewSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';
import { actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useOptionalScreenIsFocused } from '@/utils/navigation/useOptionalScreenIsFocused';

import { readHomeArrival, useHomeArrivalComposerFocus, useHomeMachineArrival, whenHomeArrivalEnds, type HomeMachineArrival } from '../homeArrival';
import { HomeJoiningMachinePlacement } from './HomeJoiningMachinePlacement';
import { HubComposerSuggestions, type HomeComposerSuggestionFill } from './suggestions/HubComposerSuggestions';

/**
 * Home's "Start a session": the real New Session composer (the same surface and model as `/new`,
 * embedded through `NewSessionEmbeddedHostProvider`) at the page column's width, with suggestions
 * under it that fill it.
 *
 * Home starts on the ordinary-entry draft, the one "+" opens, so a draft begun in either place
 * continues in the other. Typing and Enter start the session here; the app then opens it, and the
 * next time Home is shown it holds a fresh draft.
 *
 * The folded draft summary stays in the same seat until the person opens the editor or fills a suggestion. A draft
 * whose start is not settled opens by itself: its card says whether that failed and what may cost money, and a
 * message that arrived leaves the draft.
 */
/**
 * How the suggestions stand: `tiles` on the plain page; under Home's atmosphere they step back to links or
 * pills, wherever the composer sits; `none` while no machine exists, when no suggestion could run yet (58d AF1).
 * Home decides this once for both of its paths.
 */
export type HubComposerSuggestionsPresentation = 'tiles' | 'links' | 'pills' | 'none';

type HubComposerSectionProps = Readonly<{
    suggestions: HubComposerSuggestionsPresentation;
    /**
     * `hero`: under Home's atmosphere the composer stands in the hero's own column (it supplies the
     * width and rhythm). The hero measures its suggestions separately from the composer band.
     */
    hero?: Readonly<{
        suggestionsRef: React.Ref<View>;
        onLayout: () => void;
    }>;
}>;

export const HubComposerSection = React.memo(function HubComposerSection(props: HubComposerSectionProps) {
    const destinationVisible = useDestinationVisibility();
    const screenFocused = useOptionalScreenIsFocused();
    const docked = useNewSessionShellHost()?.visible === true;
    const pending = useHomeMachineArrival();
    const focused = destinationVisible && screenFocused;
    // Measured while the composer stands here, so the place it leaves keeps its height.
    const composerHeight = React.useRef<number | undefined>(undefined);
    // Home shares the ordinary draft with /new. A retained pane releases its composer, including its local
    // attachment controller, before the visible route takes that draft; the dock takes it through `docked`.
    // A page that only covers Home's screen (Settings, a Session) takes no draft: the composer stays mounted
    // and hidden, its effects withdrawn, so a return neither rebuilds it nor re-asks what it already holds.
    if (!destinationVisible) return null;
    return (
        <React.Activity mode={screenFocused ? 'visible' : 'hidden'}>
            {docked
                ? <HubComposerHeld {...props} height={composerHeight.current} />
                : <HubComposerSectionContent {...props} composerHeight={composerHeight} machineArrival={focused ? pending : null} />}
        </React.Activity>
    );
});

type HubComposerFill = (suggestion: HomeComposerSuggestionFill) => void;

/** The draft's params for a suggestion: an explicit fill that replaces what is typed, never a send. */
function suggestionParams(suggestion: HomeComposerSuggestionFill) {
    return {
        suggestedPrompt: suggestion.prompt,
        suggestedDirectory: suggestion.placement?.directory,
        ...(suggestion.placement
            ? {
                spawnServerId: suggestion.placement.serverId ?? undefined,
                machineId: suggestion.placement.machineId,
            }
            : {}),
    };
}

/** The composer's place under Home's greeting, with the suggestions that fill it. */
function HubComposerStack(props: HubComposerSectionProps & Readonly<{ composer: React.ReactNode; onFill: HubComposerFill }>) {
    const presentation = props.suggestions === 'none' ? null : props.suggestions;
    const hero = props.hero;
    if (hero) {
        return (
            <View testID="hub-composer" style={styles.heroStack}>
                {props.composer}
                {presentation ? (
                    <View ref={hero.suggestionsRef} onLayout={hero.onLayout}>
                        <HubComposerSuggestions onFill={props.onFill} presentation={presentation} />
                    </View>
                ) : null}
            </View>
        );
    }
    return (
        // The composer reserves its status line above the card (launch blockers and progress say themselves
        // there without moving it): that row is the room above this section, so it adds no section gap of its own.
        <ItemGroup surface="none" header="none">
            <View testID="hub-composer" style={presentation === 'tiles' ? styles.stack : styles.heroStack}>
                {props.composer}
                {presentation ? <HubComposerSuggestions onFill={props.onFill} presentation={presentation} /> : null}
            </View>
        </ItemGroup>
    );
}

/**
 * While the draft is docked, Home's composer holds its place as a quiet line: one draft, one editor. The line points
 * at the open dock; a folded dock shows nothing below, so it reads the draft itself, as Home's closed field does.
 * Pressing it, or a suggestion, goes to the dock. It leaves the composer's outcome line empty beneath it, so
 * the suggestions stay where they were.
 */
function HubComposerHeld(props: HubComposerSectionProps & Readonly<{ height: number | undefined }>) {
    const { theme } = useUnistyles();
    const boundary = useAtmosphereBandBoundary();
    const shell = useNewSessionShellHost()!;
    const { collapsed, open, host: { params, setParams } } = shell;
    const scope = useActiveServerAccountScopeLifetime()?.scope ?? null;
    const folded = useNewSessionDraftDockPresentation(scope, collapsed && typeof params.draftId === 'string' ? params.draftId : null, true);
    const outcomeRoom = resolveNewSessionOutcomeSlotStyle(theme).minHeight;
    const fill = React.useCallback((suggestion: HomeComposerSuggestionFill) => {
        setParams(suggestionParams(suggestion));
        open();
    }, [open, setParams]);
    return <HubComposerStack {...props} onFill={fill} composer={(
        <Pressable ref={boundary?.ref} onLayout={boundary?.onLayout} testID="hub-composer-held" accessibilityRole="button" onPress={() => open()}
            style={{ marginBottom: outcomeRoom }}>
            <GlassSurface surfaceGroup="card" finishRole="composer" style={[styles.held, { height: props.height === undefined ? undefined : props.height - outcomeRoom }]}>
                {!collapsed ? <Text variant="body" style={{ color: theme.colors.text.secondary }}>{t('homeComposer.draftOpenBelow')}</Text>
                    : folded.hasText ? <Text variant="body" numberOfLines={2} style={{ color: theme.colors.text.primary }}>{folded.text}</Text>
                    : <Text variant="body" style={{ color: theme.colors.composer.chipTint }}>{folded.name ?? (folded.isBot ? t('bots.new') : t('session.inputPlaceholder'))}</Text>}
            </GlassSurface>
        </Pressable>
    )} />;
}

function HubComposerClosed(props: Readonly<{ draftId: string | null; onOpen: () => void; onBlur: () => void; showEditor: () => void; isDraftPresented: (draftId: string) => boolean }>) {
    const { theme } = useUnistyles();
    const lifetime = useActiveServerAccountScopeLifetime();
    const { draftId, onOpen, showEditor } = props;
    const { hasText, isBot, name, text, startUnsettled, launchRequestId } = useNewSessionDraftDockPresentation(lifetime?.scope ?? null, draftId, true);
    const router = useRouter();
    const { isDraftPresented } = props;
    React.useLayoutEffect(() => {
        if (!lifetime || !draftId || !launchRequestId) return;
        // Recovery can finish while the Home field is still waiting for the editor bundle.
        actionOperationPresentationCoordinator.register({
            ...lifetime.scope,
            requestId: launchRequestId,
            onStart: 'current',
            readNewSessionRecoverySurface: () => ({
                isDocked: false,
                isLaunching: () => false,
                isPresented: () => lifetime.isCurrent() && isDraftPresented(draftId),
                replace: router.replace,
                disableDraftPersistence: () => {},
                retireManagedAcquisition: () => {},
            }),
        });
    }, [lifetime, draftId, launchRequestId, router, isDraftPresented]);
    React.useEffect(() => { if (startUnsettled) showEditor(); }, [startUnsettled, showEditor]);
    const label = name ?? (isBot ? t('bots.new') : t('session.inputPlaceholder'));
    const draftBadge = hasText ? t('sessionDrafts.badge') : null;
    const input = React.useRef<NativeTextInput>(null);
    const focus = React.useCallback(() => input.current?.focus(), []);
    const focused = useOptionalScreenIsFocused();
    useAtmosphereComposerText(hasText, focused);
    React.useLayoutEffect(() => focused ? registerHomeNewSessionComposerFocus(focus) : undefined, [focus, focused]);
    // The composer field's own size (the transcript's for this pointer), so the live field takes over without a jump.
    const fieldTextStyle = useComposerFieldTextStyle();
    const textMaxHeight = useNewSessionRestingTextMaxHeight();
    const textMaxLines = textMaxHeight === undefined ? undefined : Math.max(1, Math.floor(textMaxHeight / fieldTextStyle.lineHeight));
    const [typing, setTyping] = React.useState(false);
    const showsDraftText = Platform.OS === 'web' && hasText && !typing;
    const touch = useHappierTouchPrimaryPointer(Platform.OS);
    const setText = React.useCallback((next: string) => {
        if (!draftId || !lifetime?.isCurrent()) return;
        writeNewSessionDraft({ scope: lifetime.scope, draftId, patch: { text: next }, materializationIntent: 'userEdit' });
        if (next.trim()) rememberOrdinaryNewSessionDraftId(lifetime.scope, draftId);
    }, [draftId, lifetime]);
    useKeyboardShortcutHandlers({ 'composer.focus': focus });
    // The field takes typing as Home first appears. A touch keyboard waits for a tap.
    const landing = useHomeArrivalComposerFocus() && !touch;
    const editable = Boolean(lifetime && draftId);
    React.useLayoutEffect(() => { if (landing && editable) focus(); }, [editable, focus, landing]);
    return (
        <Pressable accessible={false} focusable={false} onPress={focus}>
            <AgentInputNewSessionRestingBox input={(
                <View style={styles.field}>
                {/* A web field keeps the rows it was given, so the draft's own words hold its height,
                    as the live editor grows. Until the field is typed in, they are also what is read: a longer draft ends in an ellipsis. */}
                {Platform.OS === 'web' ? (
                    <Text aria-hidden numberOfLines={textMaxLines} style={[styles.input, fieldTextStyle, showsDraftText ? null : styles.unseen]}>{`${text ?? ''}\u200b`}</Text>
                ) : null}
                <TextInput ref={input} testID="hub-composer.open" accessibilityLabel={label}
                    accessibilityValue={draftBadge ? { text: draftBadge } : undefined}
                    placeholder={label} placeholderTextColor={theme.colors.composer.chipTint}
                    style={[styles.input, fieldTextStyle, Platform.OS === 'web' ? styles.fieldOverRoom : null, showsDraftText ? styles.unseen : null]} multiline value={text ?? ''} editable={editable}
                    onFocus={() => { setTyping(true); onOpen(); }} onBlur={() => { setTyping(false); props.onBlur(); }} onChangeText={setText} />
                </View>
            )} trailing={draftBadge
                ? <Text variant="meta" numberOfLines={1} style={{ color: theme.colors.text.secondary, lineHeight: fieldTextStyle.lineHeight }}>{draftBadge}</Text>
                : null} />
        </Pressable>
    );
}

function HubComposerSectionContent(props: HubComposerSectionProps & Readonly<{
    composerHeight: React.MutableRefObject<number | undefined>;
    machineArrival: HomeMachineArrival | null;
}>) {
    const { host, markDemanded } = useNewSessionEmbeddedHostState();
    const draftId = typeof host.params.draftId === 'string' ? host.params.draftId : null;
    const setHostParams = host.setParams;
    const focusedDraft = React.useRef<string | null>(null);
    const showEditor = React.useCallback(() => {
        // The editor is heavy: asked for as Home arrives, it waits for the move, and the closed field keeps the typing meanwhile.
        if (readHomeArrival().phase === 'none') React.startTransition(markDemanded);
        else void whenHomeArrivalEnds().then(() => React.startTransition(markDemanded));
    }, [markDemanded]);
    const open = React.useCallback(() => {
        focusedDraft.current = draftId;
        showEditor();
    }, [draftId, showEditor]);
    const blur = React.useCallback(() => { focusedDraft.current = null; }, []);
    const [presented, setPresented] = React.useState<Readonly<{ draftId: string; focus: boolean }> | null>(null);
    const onDraftPresented = React.useCallback((id: string) => {
        const focus = focusedDraft.current === id;
        setPresented(current => current?.draftId === id ? current : { draftId: id, focus });
    }, []);
    const editorPresented = host.demanded && presented?.draftId === draftId;
    const focused = useOptionalScreenIsFocused();
    const presentedDraftId = React.useRef<string | null>(null);
    React.useLayoutEffect(() => {
        presentedDraftId.current = focused ? draftId : null;
        return () => { presentedDraftId.current = null; };
    }, [draftId, focused]);
    const isDraftPresented = React.useCallback((id: string) => presentedDraftId.current === id, []);
    const focusEditor = React.useCallback(() => {
        if (draftId) focusNewSessionComposerWhenPresented(draftId);
    }, [draftId]);
    React.useLayoutEffect(() => focused && editorPresented
        ? registerHomeNewSessionComposerFocus(focusEditor) : undefined, [editorPresented, focusEditor, focused]);
    // The original field owns focus until the real input can be seen and focused.
    React.useLayoutEffect(() => {
        if (editorPresented && draftId && presented?.focus) return focusNewSessionComposerWhenPresented(draftId);
    }, [draftId, editorPresented, presented?.focus]);

    const fill = React.useCallback((suggestion: HomeComposerSuggestionFill) => {
        markDemanded();
        setHostParams(suggestionParams(suggestion));
    }, [markDemanded, setHostParams]);

    const hero = props.hero;
    const boundary = useAtmosphereBandBoundary();
    const composer = (
        <View
            onLayout={(event) => {
                props.composerHeight.current = event.nativeEvent.layout.height;
                hero?.onLayout();
            }}
            testID="hub-composer.intent"
        >
            <HomeJoiningMachinePlacement pending={props.machineArrival} showControls={markDemanded}>
                <NewSessionEmbeddedHostProvider host={host}>
                    {!editorPresented ? <HubComposerClosed key={draftId} draftId={draftId} onOpen={open} onBlur={blur} showEditor={showEditor} isDraftPresented={isDraftPresented} /> : null}
                    {host.demanded ? (
                        <View style={editorPresented ? undefined : styles.pendingEditor}
                            pointerEvents={editorPresented ? 'auto' : 'none'}
                            accessibilityElementsHidden={!editorPresented}
                            importantForAccessibility={editorPresented ? 'auto' : 'no-hide-descendants'}>
                            <React.Suspense fallback={null}>
                                <ComposerBannerCollapseProvider key={draftId ?? 'home-composer'}>
                                    {/* One composer is measured at a time: the resting one leaves its place as the editor takes it. */}
                                    <AtmosphereBandBoundary.Provider value={editorPresented ? boundary : null}>
                                        <AtmosphereComposerPresented.Provider value={editorPresented && focused}>
                                            <NewSessionScreenEntry presentation="embedded" onDraftPresented={onDraftPresented} />
                                        </AtmosphereComposerPresented.Provider>
                                    </AtmosphereBandBoundary.Provider>
                                </ComposerBannerCollapseProvider>
                            </React.Suspense>
                        </View>
                    ) : null}
                </NewSessionEmbeddedHostProvider>
            </HomeJoiningMachinePlacement>
        </View>
    );
    return <HubComposerStack {...props} composer={composer} onFill={fill} />;
}

const styles = StyleSheet.create((theme) => ({
    input: {
        color: theme.colors.input.text,
        padding: 0,
        flexShrink: 1,
    },
    field: { flexShrink: 1, minHeight: 0, overflow: 'hidden' },
    unseen: { opacity: 0 },
    // Like the live editor, a draft longer than the card scrolls without a drawn scrollbar.
    fieldOverRoom: { ...NativeStyleSheet.absoluteFill, width: '100%', height: '100%', _web: { scrollbarWidth: 'none' } },
    pendingEditor: { ...NativeStyleSheet.absoluteFill, opacity: 0 },
    stack: {
        gap: 10,
    },
    held: {
        justifyContent: 'flex-start',
        padding: theme.space.s16,
        borderRadius: theme.parts.composer.radius,
    },
    // The composer already ends with its reserved outcome line: this only keeps that line off the suggestions when it speaks.
    heroStack: {
        gap: theme.space.s4,
    },
}));
