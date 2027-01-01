import { useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { resolveSessionHeaderPaint } from './sessionHeaderPaint';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, type HappierFocusable } from '@happier-dev/plugin-ui/presentation';

import { DetailsTabHeader, useDetailsTabHeaderActionsCompact, type DetailsTabHeaderAction } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { SessionHeaderPullHost, SessionHeaderPullTarget } from '@/components/sessions/shell/SessionHeaderPull';
import { SessionScreenTestIdView, useOptionalSessionScreenTestId } from '@/components/sessions/shell/sessionScreenTestIds';
import { executeSessionLifecycleAction } from '@/components/sessions/actions/sessionActionExecution';
import { promptToRenameSession } from '@/components/sessions/actions/promptToRenameSession';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { SessionBotFaceMark } from '@/components/sessions/bots/SessionBotFaceMark';
import type { SessionBotFaceFacts } from '@/components/sessions/bots/face/sessionBotFaceFacts';
import type { BotActivity } from '@/components/sessions/bots/botActivity';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { HEADER_BAND_IDENTITY_MARK_PX, HEADER_BAND_SUBTITLE_TEXT, HEADER_BAND_TITLE_TEXT } from '@/components/ui/layout/headerBand';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { useOpenProject } from '@/components/projects/useOpenProject';
import { PaneMainBody } from '@/components/ui/panels/paneMainComposerAnchor';
import { TitleText } from '@/components/ui/text/MiddleEllipsisText';
import { Text, TextInput } from '@/components/ui/text/Text';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Typography } from '@/constants/Typography';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { SessionHeaderOptionalEntriesFoldedContext, SessionHeaderTitleAccessoryCompactContext, shouldFoldSessionHeaderIconActions } from './sessionHeaderTitleCompact';
import { SessionHeaderTaskLinks, SessionHeaderTaskLinksProvider, useSessionHeaderTaskLinks, type SessionHeaderTaskSession } from './SessionHeaderTaskLinks';

/** A subtitle whose folder is a Project of this person: the folder opens it, the parts around it stay words. */
export type SessionHeaderSubtitleProject = Readonly<{
    before: readonly string[];
    folder: string;
    after: readonly string[];
    workspaceRefId: string;
    serverId: string;
    rootPath: string;
}>;

export type SessionPaneHeaderProps = Readonly<{
    title: string;
    /** A summary-only control beside the title (the role chip); detailed readers mount only after it opens. */
    titleAccessory?: React.ReactNode;
    /** Where the session runs: folder · machine (or a path), from the canonical display owner. */
    subtitle?: string;
    /** `head` keeps a path's end (the folder that tells sessions apart) when it truncates. */
    subtitleEllipsizeMode?: 'head' | 'tail';
    /** Present where the folder in `subtitle` is a Project this person may open. */
    subtitleProject?: SessionHeaderSubtitleProject;
    /** The created machine's power word ("Asleep") or the Session's plain storage; stays whole after the subtitle, which truncates first. */
    subtitleState?: string;
    badges?: ReadonlyArray<string>;
    avatarId?: string;
    /** A Bot's face; drawn in the avatar slot in place of the generic avatar. */
    botFace?: SessionBotFaceFacts | null;
    /** The Bot's state, shown in its mouth; a Bot keeps its colour while it sleeps (lab R6 header). */
    botActivity?: BotActivity;
    /** Canonical machine-scoped Agent identity mark, shown in place of the avatar on request. */
    agentIdentity?: React.ReactNode;
    isConnected?: boolean;
    flavor?: string | null;
    /** Where a reporting Session comes from (its leads), after the folder under the title (a leaf that draws nothing for a root). */
    lineage?: React.ReactNode;
    /** The sandbox the Session runs in, after the folder (a leaf that draws nothing for a Session that runs directly). */
    sandbox?: React.ReactNode;
    /** The presented Session's linked Tasks: chips in the facts line, or ⋯ rows when the measured row is short. */
    taskSession?: SessionHeaderTaskSession;
    /** The header's controls: Next, attention, Follow, ⋯, the pane's Hide. */
    rightElement?: React.ReactNode;
    /** A phone screen's Back; absent beside a permanent sidebar, where there is no stack to pop. */
    onBackPress?: () => void;
    showBackButton?: boolean;
    includeTopInset?: boolean;
    /** Phone: pulling the identity or title down opens All tabs. */
    onPullAllTabs?: () => void;
    /**
     * Rename in place on wide web layouts and open the rename dialog on compact web and native layouts.
     * Absent where the person cannot rename this session.
     */
    rename?: Readonly<{ sessionId: string; serverId: string | null; presentation?: 'inline' | 'prompt' }>;
    /** A Bot whose face this person may change: its face opens the face chooser (`session.bot.face.set`). */
    editBotFace?: Readonly<{ sessionId: string; serverId: string | null; accountLifetime?: ServerAccountScopeLifetime | null }>;
}>;

/**
 * The Session page's header (calm-shell `cshead.H1`/`H1p`): a data and interaction leaf over the one
 * entity header (`DetailsTabHeader` → `PaneHeader`). It chooses the identity mark from the person's
 * setting, composes the title with its role chip and folder · origin beneath (owner 11-15: never above), and
 * hands the controls to the band, which keeps them beside the title and compacts them when room is short.
 */
export const SessionPaneHeader = React.memo(function SessionPaneHeader(props: SessionPaneHeaderProps) {
    // Test IDs follow screen focus (one mounted Session screen carries them). Only a header with Back reads
    // that here, for the band's Back; every other ID is set by the node that carries it.
    const header = props.showBackButton !== false && props.onBackPress
        ? <SessionPaneHeaderWithBack {...props} />
        : <SessionPaneHeaderBand {...props} backTestID={undefined} />;
    return <SessionHeaderTaskLinksProvider taskSession={props.taskSession}>{header}</SessionHeaderTaskLinksProvider>;
});

function SessionPaneHeaderWithBack(props: SessionPaneHeaderProps) {
    return <SessionPaneHeaderBand {...props} backTestID={useOptionalSessionScreenTestId('session-header-back')} />;
}

const SessionPaneHeaderBand = React.memo(function SessionPaneHeaderBand(props: SessionPaneHeaderProps & Readonly<{ backTestID: string | undefined }>) {
    const { theme } = useUnistyles();
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const identityMode = useSetting('sessionHeaderIdentityDisplay');
    const wearAnchorRef = React.useRef<View | null>(null);
    const isConnected = props.isConnected ?? true;
    const promptTarget = props.rename?.presentation === 'prompt' ? props.rename : null;
    const editing = useSessionTitleEditor(props.rename ?? null, props.title);
    const [, beginRenamePrompt] = useHappyAction(React.useCallback(async () => {
        if (promptTarget) await promptToRenameSession(promptTarget, props.title);
    }, [promptTarget, props.title]));
    const beginRename = promptTarget ? beginRenamePrompt : editing.canBegin ? editing.begin : undefined;
    const conversationColumnPx = useLayoutMaxWidth('conversation');
    // Begin and Cancel are the editor's mounted current-context commands (P1 operation table): each exists only
    // while it can act, so the other retires with the editor's state.
    const titleCommands = React.useMemo(() => editing.draft !== null
        ? [{ key: 'session.header.title.cancel', title: t('sessionInfo.cancelRenameSession'), invoke: editing.cancel }]
        : beginRename ? [{ key: 'session.header.title.begin', title: t('sessionInfo.renameSession'), invoke: beginRename }] : [],
    [beginRename, editing.cancel, editing.draft]);
    useCurrentUiContextLocalCommands(titleCommands);
    // Which identity leads the header is the person's call. `agentLogo` with no resolvable agent renders
    // nothing rather than silently falling back to the avatar.
    const identity = identityMode === 'none' ? null
        : identityMode === 'agentLogo' ? props.agentIdentity ?? null
            : props.botFace ? (props.editBotFace
                // A Bot this header may edit offers its face chooser from the face itself (lab R6 header).
                // The same lively face the sidebar rows draw (owner 0936 #15): still until hovered or touched, its mood
                // change played once, never an idle loop (the Bots roster alone lives on its own).
                ? <SessionBotFaceMark {...props.editBotFace} facts={props.botFace} size={HEADER_BAND_IDENTITY_MARK_PX} mood={props.botActivity} motion="interaction" />
                : <SessionBotFace facts={props.botFace} size={HEADER_BAND_IDENTITY_MARK_PX} mood={props.botActivity} motion="interaction" />)
                : props.avatarId ? <Avatar id={props.avatarId} size={HEADER_BAND_IDENTITY_MARK_PX} monochrome={!isConnected} flavor={props.flavor} /> : null;
    // The header's fold is judged on its own measured row: the title column's width (the title row spans it),
    // which also says whether the place fits beside its state, and the Task chips' whole width, each committed only when a layout changes it.
    const [columnPx, setColumnPx] = React.useState<number | null>(null);
    const taskLinks = useSessionHeaderTaskLinks();
    const taskChipsKey = React.useMemo(() => JSON.stringify(taskLinks.map(({ key, title }) => [key, title])), [taskLinks]);
    const [taskMeasurement, setTaskMeasurement] = React.useState<Readonly<{ key: string; width: number }> | null>(null);
    const reportColumn = React.useCallback((width: number) => setColumnPx((current) => current === width ? current : width), []);
    const reportTaskChips = React.useCallback((width: number) => setTaskMeasurement((current) =>
        current?.key === taskChipsKey && current.width === width ? current : { key: taskChipsKey, width }), [taskChipsKey]);
    const taskChipsPx = taskMeasurement?.key === taskChipsKey ? taskMeasurement.width : null;
    const tasksFolded = props.taskSession !== undefined && shouldFoldSessionHeaderIconActions({ roomPx: columnPx, needPx: taskChipsPx });
    const actions = React.useMemo(() => props.rightElement ? (
        <SessionHeaderOptionalEntriesFoldedContext.Provider value={tasksFolded}>{props.rightElement}</SessionHeaderOptionalEntriesFoldedContext.Provider>
    ) : props.rightElement, [props.rightElement, tasksFolded]);
    const pullable = props.onPullAllTabs !== undefined;
    const titleControl = (
        <PullTarget pullable={pullable}>
            {editing.draft !== null ? (
                <TextInput
                    dataSet={themeSurfaceDataSet('chat-header', 'title', 'default')}
                    testID="session-header-title-input"
                    value={editing.draft}
                    onChangeText={editing.setDraft}
                    accessibilityLabel={t('sessionInfo.renameSession')}
                    placeholder={t('sessionInfo.renameSessionPlaceholder')}
                    autoFocus
                    selectTextOnFocus
                    onKeyPress={editing.onKeyPress}
                    onSubmitEditing={editing.save}
                    style={[styles.title, styles.titleInput, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'chat-header', part: 'title' } : undefined)]}
                />
            ) : (
                <SessionHeaderTitle title={props.title}
                    onBeginRename={beginRename}
                    triggerRef={editing.titleTriggerRef} linkBelow={props.lineage != null || props.subtitleProject !== undefined}
                    onRowWidth={props.taskSession || (props.subtitle && props.subtitleState) ? reportColumn : undefined} />
            )}
        </PullTarget>
    );
    const buttons = React.useMemo<readonly DetailsTabHeaderAction[] | undefined>(() => editing.draft === null ? undefined : [
        { label: t('common.cancel'), onPress: editing.cancel, testID: 'session-header-title-cancel' },
        { label: t('common.save'), tone: 'primary', onPress: editing.save, busy: editing.saving,
            disabled: !editing.draft.trim(), testID: 'session-header-title-save' },
    ], [editing.cancel, editing.draft, editing.save, editing.saving]);
    const backTestID = props.backTestID;
    const header = (
        <DetailsTabHeader
            testID="session-header"
            title={props.title}
            leading={identity ? (
                <PullTarget pullable={pullable}>
                    <SessionScreenTestIdView sessionScreenTestId="session-header-avatar">{identity}</SessionScreenTestIdView>
                </PullTarget>
            ) : undefined}
            titleControl={titleControl}
            metaLeading={props.badges?.length || props.subtitle || props.subtitleState || props.lineage || props.sandbox || props.taskSession || props.titleAccessory ? (
                <SessionScreenTestIdView {...{ dataSet: themeSurfaceDataSet('chat-header', 'facts', 'default') }}
                    style={[styles.metadataRow, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'chat-header', part: 'facts' } : undefined)]} sessionScreenTestId="session-header-metadata">
                    {props.subtitle || props.subtitleState ? (
                        <SessionHeaderSubtitle text={props.subtitle} project={props.subtitleProject} mode={props.subtitleEllipsizeMode ?? 'tail'} state={props.subtitleState} roomPx={columnPx} />
                    ) : null}
                    {props.sandbox}
                    {props.lineage}
                    {props.taskSession ? <SessionHeaderTaskLinks folded={tasksFolded} onWidth={reportTaskChips} /> : null}
                    {props.titleAccessory ? <SessionHeaderRoleSlot>{props.titleAccessory}</SessionHeaderRoleSlot> : null}
                    {props.badges?.length ? <SessionHeaderBadges labels={props.badges} /> : null}
                </SessionScreenTestIdView>
            ) : undefined}
            actions={editing.draft === null ? actions : undefined}
            buttons={buttons}
            notice={editing.reason ? <Text testID="session-header-title-reason" style={styles.reason}>{editing.reason}</Text> : undefined}
            navigation={props.showBackButton !== false && props.onBackPress ? {
                onBack: props.onBackPress,
                includeTopInset: props.includeTopInset !== false,
                ...(backTestID ? { backTestID } : {}),
            } : undefined}
            actionsFit="compact"
            // The title and controls stand on the transcript's and composer's column (owner 11-08).
            columnMaxWidthPx={conversationColumnPx}
        />
    );
    return (
        // The covered main column withdraws its header from focus and assistive technology with the body.
        <PaneMainBody ref={wearAnchorRef} {...{ dataSet: themeSurfaceDataSet('chat-header', 'root', 'default') }}
            style={[styles.container, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'chat-header', part: 'root' } : undefined)]}>
            {pullable ? (
                <SessionHeaderPullHost onOpen={props.onPullAllTabs!} hintTop={0} testID="session-header-band">{header}</SessionHeaderPullHost>
            ) : header}
            {(identityMode === 'agentLogo' || identityMode === 'none') && props.botFace && props.editBotFace
                ? <SessionBotFaceMark {...props.editBotFace} facts={props.botFace} size={HEADER_BAND_IDENTITY_MARK_PX} wearAnchorRef={wearAnchorRef} />
                : null}
        </PaneMainBody>
    );
});

/** The storage fact keeps its full name. The lower-priority Agent fact folds with the band's controls. */
function SessionHeaderBadges({ labels }: Readonly<{ labels: readonly string[] }>) {
    const compact = useDetailsTabHeaderActionsCompact();
    return (compact ? labels.slice(0, 1) : labels).map((label, index) => (
        <SessionHeaderBadge key={`${label}:${index}`} label={label} index={index} />
    ));
}

/** A header badge; its test ID follows screen focus here, so the header does not render for it. */
function SessionHeaderBadge(props: Readonly<{ label: string; index: number }>) {
    const { theme } = useUnistyles();
    return <StatusPill variant="neutral" chrome="plain" hideDot foregroundColor={theme.colors.text.secondary}
        label={props.label} labelVariant="phrase" labelNumberOfLines={1} style={styles.wholeBadge}
        testID={useOptionalSessionScreenTestId(`session-header-badge:${props.index}`)} />;
}

const LINK_SEAM_HIT_REACH = { bottom: 0 } as const;

/**
 * The title, alone on the band's title row (owner, 2026-12-01: the row holds the mark and the title; the role chip and
 * badges stand on the facts line). It truncates at the band's actions. On desktop the title is the rename field's
 * place: click or Enter begins editing.
 */
function SessionHeaderTitle(props: Readonly<{
    title: string;
    onBeginRename?: () => void;
    triggerRef?: (instance: HappierFocusable | null) => void;
    /** The folder link or the lineage breadcrumb sits flush below the title: its hit area keeps that side, the title's stops at the seam. */
    linkBelow?: boolean;
    /** The title row spans the header's title column; its width (zero when the actions take it all) feeds the header's fold. */
    onRowWidth?: (widthPx: number) => void;
}>) {
    const { theme } = useUnistyles();
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const titleText = (hovered: boolean) => (
        <TitleText dataSet={themeSurfaceDataSet('chat-header', 'title', 'default')}
            numberOfLines={1} ellipsizeMode="tail"
            style={[styles.title, hovered ? styles.titleHovered : null,
                themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'chat-header', part: 'title' } : undefined)]}>{props.title}</TitleText>
    );
    return (
        <View style={styles.titleRow} testID="session-header-title-row" onLayout={props.onRowWidth ? (event: LayoutChangeEvent) => {
            props.onRowWidth?.(Math.round(event.nativeEvent.layout.width));
        } : undefined}>
            {/* The Session's name is the page's level-one heading; it holds the rename control rather than sitting
                inside it, where a screen reader flattens a button's children. */}
            <View role="heading" aria-level={1} style={styles.titleHeading}>
                {props.onBeginRename ? (
                    <HappierPressable testID="session-header-title" accessibilityRole="button"
                        accessibilityLabel={props.title} accessibilityHint={t('sessionInfo.renameSession')}
                        onPress={props.onBeginRename} controlRef={props.triggerRef}
                        hitReach={props.linkBelow ? LINK_SEAM_HIT_REACH : undefined} style={(state) => [styles.titlePress,
                            state.focused ? styles.ringOnSeam : null,
                            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus, placement: 'inset' })]}>
                        {(state) => titleText(state.hovered)}
                    </HappierPressable>
                ) : <View testID="session-header-title" style={styles.titlePress}>{titleText(false)}</View>}
            </View>
        </View>
    );
}

/**
 * The role chip on the facts line: whole, or its role's mark while the band compacts its controls (a chip cut to
 * "O…" reads broken). The band's own fit decides it (`useDetailsTabHeaderActionsCompact`); no second measurement.
 */
function SessionHeaderRoleSlot(props: Readonly<{ children: React.ReactNode }>) {
    const compact = useDetailsTabHeaderActionsCompact();
    return (
        <View testID="session-header-role" style={styles.roleSlot}>
            <SessionHeaderTitleAccessoryCompactContext.Provider value={compact}>{props.children}</SessionHeaderTitleAccessoryCompactContext.Provider>
        </View>
    );
}

/** The separator and about four letters with their ellipsis: less than this names no place. */
const SUBTITLE_PLACE_MIN_PX = HEADER_BAND_SUBTITLE_TEXT.lineHeight * 3;

/**
 * Folder · machine, or a path. A path keeps its end when it truncates: native ellipsizes at the head;
 * the web, which has no head ellipsis, sets the line right to left while the text itself stays left to
 * right, so overflow is cut at the start without reordering the path.
 */
function SessionHeaderPlaceText(props: Readonly<{ text: string; mode: 'head' | 'tail'; testID?: string; underlined?: boolean }>) {
    const webHead = props.mode === 'head' && Platform.OS === 'web';
    return (
        <Text testID={props.testID} numberOfLines={1} ellipsizeMode={webHead ? undefined : props.mode}
            style={[styles.subtitle, webHead ? styles.subtitleHeadWeb : null, props.underlined ? styles.subtitleUnderlined : null]}>
            {webHead ? <Text style={styles.subtitleHeadTextWeb}>{props.text}</Text> : props.text}
        </Text>
    );
}

/** Spaces at a flex item's edge collapse on the web; these keep the separator's width. */
const PLACE_SEPARATOR = '\u00A0·\u00A0';

/**
 * The same line with its folder as a link to the Project. The line is cut where one text would be: at its end,
 * so what follows the folder gives way first, or, for a path, at the path's own start.
 */
function SessionHeaderProjectPlace({ project, mode }: Readonly<{ project: SessionHeaderSubtitleProject; mode: 'head' | 'tail' }>) {
    const { theme } = useUnistyles();
    const openProject = useOpenProject();
    const testID = useOptionalSessionScreenTestId('session-header-project');
    return (
        <View testID="session-header-subtitle" style={styles.subtitleWithState}>
            {project.before.length > 0 ? (
                <Text numberOfLines={1} style={styles.subtitle}>{project.before.join(' · ') + PLACE_SEPARATOR}</Text>
            ) : null}
            <HappierPressable testID={testID} accessibilityRole="link" accessibilityLabel={project.folder}
                accessibilityHint={t('sessionsList.openProject')}
                // Drawn at its text line; the finger's reach keeps off the title flush above and half the gap beside it.
                hitReach={{ top: 0, left: theme.space.s6 / 2, right: theme.space.s6 / 2 }}
                onPress={() => fireAndForget(openProject(project.workspaceRefId, {
                    serverId: project.serverId, activeRootPath: project.rootPath,
                }), { tag: 'SessionPaneHeader.openProject' })}
                style={({ focused }) => [styles.projectLink, mode === 'head' ? styles.givesWayFirst : null,
                    focused ? styles.ringOnSeam : null,
                    focusRingStyle({ focused, color: theme.colors.border.focus, placement: 'inset' })]}>
                {({ hovered }) => <SessionHeaderPlaceText text={project.folder} mode={mode} underlined={hovered} />}
            </HappierPressable>
            {project.after.length > 0 ? (
                <Text numberOfLines={1} style={[styles.subtitle, mode === 'tail' ? styles.givesWayFirst : null]}>
                    {PLACE_SEPARATOR + project.after.join(' · ')}
                </Text>
            ) : null}
        </View>
    );
}

/** Where the Session runs, and after it the state, which is never part of the folder's link. */
function SessionHeaderSubtitle(props: Readonly<{
    text?: string;
    project?: SessionHeaderSubtitleProject;
    mode: 'head' | 'tail';
    state?: string;
    roomPx: number | null;
}>) {
    const [statePx, setStatePx] = React.useState(0);
    const place = props.project ? <SessionHeaderProjectPlace project={props.project} mode={props.mode} />
        : props.text ? <SessionHeaderPlaceText testID="session-header-subtitle" text={props.text} mode={props.mode} /> : null;
    if (!props.state) return place;
    // The state is what the line is for when it is said; the place gives way to it, and leaves rather than read as one letter.
    const placeShown = place !== null && (props.roomPx === null || statePx === 0 || props.roomPx - statePx >= SUBTITLE_PLACE_MIN_PX);
    return (
        <View style={styles.subtitleWithState}>
            {placeShown ? place : null}
            {placeShown ? <Text style={[styles.subtitle, styles.subtitleState]}>{PLACE_SEPARATOR}</Text> : null}
            <Text testID="session-header-subtitle-state" numberOfLines={1} style={[styles.subtitle, placeShown ? styles.subtitleState : null]}
                onLayout={place ? (event: LayoutChangeEvent) => setStatePx(Math.round(event.nativeEvent.layout.width)) : undefined}>
                {props.state}
            </Text>
        </View>
    );
}

function PullTarget(props: Readonly<{ pullable: boolean; children: React.ReactNode }>) {
    if (!props.pullable) return <>{props.children}</>;
    return <SessionHeaderPullTarget style={styles.pullTarget}>{props.children}</SessionHeaderPullTarget>;
}

type SessionTitleEditor = Readonly<{
    draft: string | null;
    canBegin: boolean;
    /** The title trigger takes focus back when editing ends by Escape, Cancel or an acknowledged save. */
    titleTriggerRef: (instance: HappierFocusable | null) => void;
    saving: boolean;
    reason: string | null;
    setDraft: (value: string) => void;
    begin: () => void;
    cancel: () => void;
    save: () => void;
    onKeyPress: (event: { nativeEvent: { key: string; isComposing?: boolean }; preventDefault?: () => void }) => void;
}>;

/**
 * The inline title editor's local draft (Discussion's rename pattern): Enter saves outside an IME
 * composition, Escape cancels, blur keeps the draft. Only an acknowledged save ends editing; a refusal,
 * failure or pending approval keeps the draft with its reason. Writes through `session.title.set`.
 */
function useSessionTitleEditor(target: SessionPaneHeaderProps['rename'] | null, title: string): SessionTitleEditor {
    const [draft, setDraftState] = React.useState<string | null>(null);
    const [saving, setSaving] = React.useState(false);
    const [reason, setReason] = React.useState<string | null>(null);
    const draftRef = React.useRef<string | null>(null);
    const setDraft = React.useCallback((value: string | null) => {
        draftRef.current = value;
        setDraftState(value);
    }, []);
    const savingRef = React.useRef(saving);
    savingRef.current = saving;
    const returnFocusRef = React.useRef(false);
    const titleTriggerRef = React.useCallback((instance: HappierFocusable | null) => {
        if (!instance || !returnFocusRef.current) return;
        returnFocusRef.current = false;
        instance.focus?.();
    }, []);
    const canBegin = target !== null && Platform.OS === 'web';
    const begin = React.useCallback(() => {
        if (!target || Platform.OS !== 'web') return;
        setReason(null);
        setDraft(title);
    }, [setDraft, target, title]);
    const cancel = React.useCallback(() => {
        if (draftRef.current !== null) returnFocusRef.current = true;
        setDraft(null);
        setReason(null);
    }, [setDraft]);
    const save = React.useCallback(() => {
        const submittedDraft = draftRef.current;
        const next = submittedDraft?.trim();
        if (!target || !next || savingRef.current) return;
        if (next === title.trim()) { cancel(); return; }
        const lifetime = captureActiveServerAccountScopeCurrentness();
        setSaving(true);
        setReason(null);
        void executeSessionLifecycleAction('session.title.set', target.sessionId, { serverId: target.serverId }, next)
            .then((result) => {
                if (!lifetime.isCurrent()) return;
                if (result.success) {
                    if (draftRef.current === submittedDraft) cancel();
                    return;
                }
                setReason(result.code === 'approval_request_created' ? t('sessionInfo.renameWaitingForApproval')
                    : result.message ?? t('sessionInfo.failedToRenameSession'));
            }, () => { if (lifetime.isCurrent()) setReason(t('sessionInfo.failedToRenameSession')); })
            .finally(() => { if (lifetime.isCurrent()) setSaving(false); });
    }, [cancel, target, title]);
    const onKeyPress = React.useCallback<SessionTitleEditor['onKeyPress']>((event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.nativeEvent.key === 'Escape') { event.preventDefault?.(); cancel(); }
    }, [cancel]);
    return { draft, canBegin, titleTriggerRef, saving, reason, setDraft, begin, cancel, save, onKeyPress };
}

const styles = StyleSheet.create((theme) => ({
    container: {
        position: 'relative',
        zIndex: 100,
    },
    // The title row takes the room the band leaves it (never only its content), so its measured width is
    // the room the chip is judged against: a content-sized row could only ever shrink the chip to its
    // mark and never see the room come back (the chip stayed a bare glyph beside an ample header).
    pullTarget: {
        flexShrink: 1,
        flexGrow: 1,
        minWidth: 0,
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        minWidth: 0,
        flexShrink: 1,
        flexGrow: 1,
    },
    titleHeading: {
        flexShrink: 1,
        minWidth: 0,
    },
    titlePress: {
        flexShrink: 1,
        minWidth: 0,
        borderRadius: theme.borderRadius.sm,
    },
    title: {
        ...HEADER_BAND_TITLE_TEXT,
        ...Typography.default('semiBold'),
        color: resolveSessionHeaderPaint(theme, 'title').foreground.color,
        flexShrink: 1,
    },
    titleHovered: {
        color: theme.colors.text.primary,
    },
    titleInput: {
        flex: 1,
        minWidth: 0,
        paddingVertical: 0,
    },
    // The role keeps its whole chip (or its compact mark); the project before it gives way first.
    roleSlot: {
        flexShrink: 0,
    },
    metadataRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        flexShrink: 1,
        minWidth: 0,
    },
    wholeBadge: {
        flexShrink: 0,
    },
    subtitle: {
        ...HEADER_BAND_SUBTITLE_TEXT,
        ...Typography.default(),
        marginTop: 0,
        flexShrink: 1,
        minWidth: 0,
        color: theme.colors.text.secondary,
    },
    subtitleWithState: {
        flexDirection: 'row',
        alignItems: 'baseline',
        flexShrink: 1,
        minWidth: 0,
    },
    subtitleUnderlined: {
        textDecorationLine: 'underline',
    },
    projectLink: {
        flexShrink: 1,
        minWidth: 0,
        borderRadius: theme.borderRadius.sm,
    },
    // The title and the folder stand flush, so a ring held off either box runs through the other line's letters.
    // While focused, the box opens into the free leading below and beside its words (the margins give the room back,
    // nothing moves) and the ring is drawn inside it, clear of both lines.
    ringOnSeam: {
        paddingHorizontal: theme.space.s4,
        marginHorizontal: -theme.space.s4,
        paddingBottom: theme.space.s2,
        marginBottom: -theme.space.s2,
    },
    givesWayFirst: {
        flexShrink: 100_000,
    },
    subtitleState: {
        flexShrink: 0,
    },
    subtitleHeadWeb: {
        writingDirection: 'rtl',
        textAlign: 'left',
    },
    subtitleHeadTextWeb: {
        writingDirection: 'ltr',
        unicodeBidi: 'isolate',
    },
    reason: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        paddingHorizontal: theme.space.s16,
        paddingBottom: theme.space.s6,
    },
}));
