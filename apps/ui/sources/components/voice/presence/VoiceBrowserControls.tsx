import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { BrowserRecordingCapsule } from '@/components/browser/recording/BrowserRecordingCapsule';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { formatBrowserDisplayUrl } from '@/sync/domains/browser/shell';
import { isRunningComputerRecording } from '@/sync/domains/computer/computerRecording';
import { useStorage } from '@/sync/domains/state/storage';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { isVoiceShareUseApprovalId } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getGlobalVoiceVisualAttemptId, getRegisteredVoiceVisualFeature, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { readVoiceVisualPreferences } from '@/voice/visual/readVoiceVisualPreferences';
import type { VoiceVisualAccess, VoiceVisualComputerBinding, VoiceVisualFeatureRegistration, VoiceVisualSelection } from '@/voice/visual/registerVoiceVisualFeature';
import { resolveSharedBrowserViewName, useSharedBrowserView } from '@/voice/visual/sharedBrowserView';
import { resolveVoiceRunWatchMessage } from '@/voice/visual/resolveVoiceRunWatchMessage';
import { resolveComputerRegionWatchMessage } from '@/voice/visual/resolveComputerRegionWatchMessage';
import { resolveVoiceBrowserWatchMessage } from '@/voice/visual/resolveVoiceBrowserWatchMessage';
import type { VoiceBrowserWorkState } from '@/voice/visual/voiceBrowserWork';

import { findAskedBrowserStep } from './useVoiceWaitingRequests';
import { showVoiceShowHappier, type VoiceShowHappierTab } from './VoiceShowHappier';

type Feature = Extract<VoiceVisualFeatureRegistration, { available: true }>;
const execute = createFrontDoorActionExecute();
/** The call whose sharing preference already opened the card: it opens by itself once, wherever Voice is shown. */
let summonedAttemptId: string | null = null;
const styles = StyleSheet.create(theme => ({
    column: { gap: theme.space.s8 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    band: { gap: theme.space.s8 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    names: { flex: 1, minWidth: 0 },
    name: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    shrinks: { flexShrink: 1 },
    word: { color: theme.colors.text.primary },
    controlling: { color: theme.colors.accent.blue },
    quiet: { color: theme.colors.text.secondary },
    action: { flex: 1 },
    trigger: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    triggerPlace: { alignSelf: 'flex-start', marginTop: theme.space.s2 },
}));

type Scope = Parameters<typeof readVoiceVisualPreferences>[0];
type SharingProps = Readonly<{ canUseBrowserTools: boolean; processor: string }>;
type VisualControlsProps = SharingProps & Readonly<{
    /** Voice is answering now. */
    working?: boolean;
    /** Given while Voice works and nothing beside this stops that. */
    onStop?(): void }>;

/** What this call can be shown, once this build has said that it can. */
function useVoiceVisualFeature(): Readonly<{ attemptId: string; scope: Scope | null; feature: Feature }> | null {
    const scope = useStorage(state => state.profileScope) ?? null;
    const readAttempt = () => getGlobalVoiceVisualAttemptId(scope);
    const attemptId = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readAttempt, readAttempt);
    const [registered, setRegistered] = React.useState<Readonly<{ attemptId: string; feature: Feature }> | null>(null);
    React.useEffect(() => {
        const registration = attemptId ? getRegisteredVoiceVisualFeature(attemptId) : null;
        if (!attemptId || !registration) return;
        let current = true;
        fireAndForget(registration.then(feature => {
            if (feature?.available && current) setRegistered({ attemptId, feature });
        }), { tag: 'VoiceBrowser.register' });
        return () => { current = false; };
    }, [attemptId]);
    return attemptId && registered?.attemptId === attemptId ? { attemptId, scope, feature: registered.feature } : null;
}

/** What Voice sees now: a computer's window or display, a Browser tab, or nothing. */
function useSharedSource(feature: Feature, attemptId: string) {
    const readBrowser = () => feature.readVoiceVisualSelection(attemptId);
    const computer = React.useSyncExternalStore(feature.subscribeShare, feature.readComputerShare, feature.readComputerShare);
    const browser = React.useSyncExternalStore(feature.subscribeShare, readBrowser, readBrowser);
    return { computer, browser: computer ? null : browser };
}

/** Beside the call's own words: nothing is shared, or change what is (lab `summon:empty`). It opens Show Happier. */
export function VoiceSharingTrigger(props: SharingProps) {
    const visual = useVoiceVisualFeature();
    return visual ? <SharingTrigger key={visual.attemptId} {...props} {...visual} /> : null;
}

const SUMMON_TABS: Readonly<Record<string, VoiceShowHappierTab | undefined>> = {
    active_browser_tab: 'browser', front_window: 'window', whole_display: 'display',
};

function SharingTrigger({ attemptId, scope, feature, canUseBrowserTools, processor }: SharingProps & NonNullable<ReturnType<typeof useVoiceVisualFeature>>) {
    const { theme } = useUnistyles();
    const { computer, browser } = useSharedSource(feature, attemptId);
    const anchor = React.useRef<View | null>(null);
    const shared = computer ?? browser;
    const open = (initialTab?: VoiceShowHappierTab) => showVoiceShowHappier({
        feature, attemptId, canUseBrowserTools, processor, anchor: { kind: 'view', ref: anchor }, ...(initialTab ? { initialTab } : {}),
    });
    const summon = React.useRef(open);
    summon.current = open;
    React.useEffect(() => {
        if (summonedAttemptId === attemptId) return;
        summonedAttemptId = attemptId;
        const tab = scope ? SUMMON_TABS[readVoiceVisualPreferences(scope).summonShare] : undefined;
        if (tab && !feature.readComputerShare() && !feature.readVoiceVisualSelection(attemptId)) summon.current(tab);
    }, [attemptId, feature, scope]);
    const label = t(shared ? 'voicePresence.browser.changeShare' : 'settingsVoice.visual.none');
    return <View ref={anchor} collapsable={false} style={styles.triggerPlace}>
        <HappierPressable testID="voice-sharing-trigger" accessibilityRole="button"
            accessibilityLabel={shared ? label : `${t('voicePresence.showHappier')}: ${label}`}
            onPress={() => open(computer ? computer.source.target.kind : browser ? 'browser' : undefined)} style={styles.trigger}>
            <Icon name={shared ? 'eye' : 'eye-slash'} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
            <Text variant="meta" style={styles.quiet}>{label}</Text>
            <Icon name="caret-down" size={ICON_SIZE.xxs} color={theme.colors.text.secondary} />
        </HappierPressable>
    </View>;
}

/** What Voice sees and may do now, with the person's own way to give, take back or end it (lab `see:ask`, `use:control`). */
export function VoiceVisualControls(props: VisualControlsProps) {
    const visual = useVoiceVisualFeature();
    return visual ? <SharedVisual key={visual.attemptId} {...props} {...visual} /> : null;
}

function SharedVisual({ attemptId, feature, canUseBrowserTools, processor, working, onStop }: VisualControlsProps & NonNullable<ReturnType<typeof useVoiceVisualFeature>>) {
    const { computer, browser } = useSharedSource(feature, attemptId);
    const runWatchState = React.useSyncExternalStore(feature.runWatch.subscribe, feature.runWatch.read, feature.runWatch.read);
    const runWatchMessage = resolveVoiceRunWatchMessage(runWatchState);
    const windowClosed = React.useSyncExternalStore(feature.subscribeShare, feature.readComputerWindowClosed, feature.readComputerWindowClosed);
    if (!computer && !browser && !runWatchMessage && !windowClosed) return null;
    return <View style={styles.column}>
        {runWatchMessage ? <Text variant="meta" testID="voice-run-watch-result">{runWatchMessage}</Text> : null}
        {windowClosed ? <Text variant="meta" testID="voice-computer-window-closed">{t('computerUse.picker.closed')}</Text> : null}
        {computer ? <SharedComputer feature={feature} share={computer} processor={processor} working={working === true} onStop={onStop} /> : null}
        {browser ? <SharedPage feature={feature} selection={browser} processor={processor} /> : null}
        {browser && canUseBrowserTools ? <BrowserConditionWatch key={JSON.stringify([browser.target, browser.access])}
            feature={feature} selection={browser} /> : null}
    </View>;
}

function SharedComputer({ feature, share, processor, working, onStop }: Readonly<{
    feature: Feature; share: VoiceVisualComputerBinding; processor: string; working: boolean; onStop?(): void;
}>) {
    const { theme } = useUnistyles();
    const machineName = useServerScopedMachineLabel(share.accountScope.serverId, share.source.machineId);
    const readResult = () => feature.readComputerControlResult(share);
    const result = React.useSyncExternalStore(feature.subscribeComputerControlResult, readResult, readResult);
    const readActor = () => feature.readComputerActor(share);
    const subscribeActor = React.useCallback((listener: () => void) => feature.subscribeComputerActor(share, listener), [feature, share]);
    const actor = React.useSyncExternalStore(subscribeActor, readActor, readActor);
    const readRecording = () => feature.readComputerRecording(share);
    const recording = React.useSyncExternalStore(feature.subscribeComputerControlResult, readRecording, readRecording);
    const readRegion = () => feature.regionWatch.read(share);
    const region = React.useSyncExternalStore(feature.regionWatch.subscribe, readRegion, readRegion);
    const readWatchActive = () => !!feature.regionWatch.readStream(share);
    const watchActive = React.useSyncExternalStore(feature.regionWatch.subscribe, readWatchActive, readWatchActive);
    const name = share.title ?? t('computerUse.presentation.tabFallback');
    const controlStatus = !result ? null
        : !result.ok ? resolveActionExecutionFailureMessage(
            result.actionFailure ?? { ok: false, errorCode: result.code }, t('common.requestFailed'),
        )
        : result.value.status === 'interrupted'
            ? (result.value.completion === 'unknown' ? t('computerUse.presentation.inputUnknown') : null)
            : result.value.status === 'failed'
                ? resolveActionExecutionFailureMessage({ ok: false, errorCode: result.value.code }, t('common.requestFailed'))
                : result.value.status === 'target_selection_required' ? t('computerUse.request.choose') : null;
    const watchStatus = resolveComputerRegionWatchMessage(region)
        || (region?.status === 'watching'
                ? t(region.area === 'whole_picture' ? 'voicePresence.heldPicture.screenWatching' : 'voicePresence.heldPicture.watching') : '');
    const uses = share.access === 'use';
    const held = uses && actor === 'person';
    // Its last step was its own and it still answers; between turns it only looks.
    const acts = uses && working && actor === 'voice';
    const control = (next: 'take_over' | 'continue') => fireAndForget(feature.controlSharedWork(next), { tag: `VoiceComputer.${next}` });
    return <View style={styles.band}>
        <SharedName name={name} access={share.access} testID="voice-glance-computer-shared"
            state={held ? 'held' : acts ? 'acts' : 'sees'} place={machineName ?? undefined} destination={share.imageDestination ?? processor} />
        {recording && isRunningComputerRecording(recording)
            ? <BrowserRecordingCapsule recording={recording} testID="voice-glance-computer-recording"
                onStop={() => fireAndForget(feature.stopComputerRecording(share, recording), { tag: 'VoiceComputer.recording.stop' })} />
            : null}
        {controlStatus && <Text variant="meta">{controlStatus}</Text>}
        {watchStatus ? <Text variant="meta">{watchStatus}</Text> : null}
        <PoliteAccessibilityStatus statusTestID="voice-computer-share-announcement"
            transitionKey={controlStatus ?? 'computer-shared'} announcement={controlStatus ?? t('computerUse.request.shared', { target: name })} />
        <View style={styles.row}>
            {!uses ? <AllowControl feature={feature} selection={share} name={name} /> : actor !== 'stopping'
                ? <RoundButton size="small" display="secondary" style={styles.action} testID={held ? 'voice-glance-computer-hand-back' : 'voice-glance-computer-take'}
                    title={t(held ? 'browserPresence.handBack' : 'browserPresence.takeControl')} onPress={() => control(held ? 'continue' : 'take_over')}
                    leading={held ? undefined : <Icon name="hand" size={ICON_SIZE.xs} color={theme.colors.text.primary} />} />
                : null}
            <RoundButton size="small" display="secondary" style={styles.action} testID="voice-glance-computer-stop"
                title={t('computerUse.picker.stopSharing')} onPress={() => feature.stopSharing(share)} />
        </View>
        {watchActive || (onStop && feature.canStopSharedWork()) ? <View style={styles.row}>
            {onStop && feature.canStopSharedWork() ? <RoundButton size="small" display="secondary"
                testID="voice-glance-computer-stop-work" title={t('common.stop')} onPress={onStop} /> : null}
            {watchActive ? <RoundButton size="small" display="secondary" testID="voice-glance-computer-stop-watch"
                title={t(region?.area === 'marked_region' ? 'voicePresence.heldPicture.stopWatch' : 'voicePresence.browser.stopWatch')} onPress={() => feature.stopWatching(share)} /> : null}
        </View> : null}
    </View>;
}

/** The page the shared tab shows now. Voice's work there has its own card, with Take control in it. */
function SharedPage({ feature, selection, processor }: Readonly<{ feature: Feature; selection: VoiceVisualSelection; processor: string }>) {
    const view = useSharedBrowserView(selection);
    const name = resolveSharedBrowserViewName(view);
    const work = React.useSyncExternalStore(feature.browserWork.subscribe, feature.browserWork.read, feature.browserWork.read);
    return <View style={styles.band}>
        <SharedName name={name} access={selection.access} testID="voice-browser-shared-page" state={resolveSharedPageState(work)}
            place={t('computerUse.presentation.sourceBrowser')} destination={selection.imageDestination ?? processor} />
        <View style={styles.row}>
            {selection.access === 'see' ? <AllowControl feature={feature} selection={selection} name={name} /> : null}
            <RoundButton size="small" display="secondary" style={styles.action} testID="voice-browser-stop-sharing"
                title={t('computerUse.picker.stopSharing')} onPress={() => feature.stopSharing(selection)} />
        </View>
    </View>;
}

/** The work card's own state, in the band's words (lab `use:control`, `use:taken`, `use:paused`, `use:send`). */
function resolveSharedPageState(work: VoiceBrowserWorkState | null): SharedState {
    if (!work) return 'sees';
    if (work.hold === 'taken') return 'held';
    if (work.phase === 'review' || findAskedBrowserStep(work)) return 'waits';
    if (work.phase === 'working') return work.hold === 'paused' ? 'paused' : 'acts';
    return work.phase === 'sending' ? 'acts' : 'sees';
}

/**
 * The share's owner says whether this running share may be widened; where it may not, there is nothing to press.
 * While Voice asks for the same thing, its request on the card is the one place to decide it.
 */
function AllowControl({ feature, selection, name }: Readonly<{
    feature: Feature; selection: VoiceVisualSelection | VoiceVisualComputerBinding; name: string;
}>) {
    const { subscribe, read } = feature.waitingRequests;
    const readAsked = () => read().some(request => isVoiceShareUseApprovalId(request.artifactId));
    const asked = React.useSyncExternalStore(subscribe, readAsked, readAsked);
    if (asked || !feature.reviewUseOfShare(selection)) return null;
    return <RoundButton size="small" display="secondary" style={styles.action} testID="voice-allow-control" title={t('voicePresence.allowControl')}
        onPress={() => fireAndForget((async () => {
            const review = feature.reviewUseOfShare(selection);
            if (!review) return;
            const allowed = await Modal.confirm(t('voicePresence.allowControlTitle', { name }),
                [t('settingsVoice.visual.useNote'), t('computerUse.picker.goesTo', { destination: review.destination })].join('\n\n'),
                { signal: selection.signal, confirmText: t('voicePresence.allowControl'), cancelText: t('voicePresence.keepSeeOnly') });
            if (allowed) await review.share();
        })(), { tag: 'VoiceShare.allowControl' })} />;
}

/** Who works in what is shared now. Everything but looking is Voice at work there, unless the person holds it. */
type SharedState = 'sees' | 'acts' | 'waits' | 'paused' | 'held';
const SHARED_WORD = {
    sees: 'voicePresence.viewing', acts: 'voicePresence.controlling', waits: 'sessionCompanion.status.waitingForYou',
    paused: 'voicePresence.browserWork.paused', held: 'browserPresence.youHaveControl',
} as const satisfies Record<SharedState, Parameters<typeof t>[0]>;

/** One line for what Voice does and where, one for whose picture goes to whom. A long name gives way, so the words stay readable. */
function SharedName({ name, access, state, place, destination, testID }: Readonly<{
    name: string; access: VoiceVisualAccess; state: SharedState; place?: string; destination: string; testID: string;
}>) {
    const { theme } = useUnistyles();
    const color = state === 'sees' ? theme.colors.state.success.foreground : state === 'held' ? theme.colors.text.primary : theme.colors.accent.blue;
    return <View style={styles.head}>
        <StatusDot color={color} />
        <View style={styles.names}>
            <View style={styles.name}>
                <Text variant="label" emphasis="semiBold" style={state === 'sees' || state === 'held' ? styles.word : styles.controlling}>
                    {t(SHARED_WORD[state])}
                </Text>
                <Text variant="label" style={styles.word}>·</Text>
                <Text variant="label" numberOfLines={1} style={[styles.word, styles.shrinks]} testID={testID}>{name}</Text>
            </View>
            <Text variant="meta" numberOfLines={1} style={styles.quiet}>{[place, destination].filter(Boolean).join(' · ')}</Text>
        </View>
        {state === 'sees' ? <StatusPill variant="neutral" hideDot labelVariant="phrase"
            label={t(access === 'see' ? 'settingsVoice.visual.see' : 'settingsVoice.visual.use')} /> : null}
    </View>;
}

function BrowserConditionWatch({ feature, selection }: Readonly<{
    feature: Feature; selection: VoiceVisualSelection;
}>) {
    const [editing, setEditing] = React.useState(false);
    const [locator, setLocator] = React.useState('');
    const [seconds, setSeconds] = React.useState('');
    const watch = feature.browserWatch;
    const read = () => watch.read(selection);
    const state = React.useSyncExternalStore(watch.subscribe, read, read);
    const readWatching = () => watch.isActive(selection);
    const watching = React.useSyncExternalStore(watch.subscribe, readWatching, readWatching);
    const timeoutMs = Number(seconds) * 1000;
    const locatorValue = locator.trim();
    const message = resolveVoiceBrowserWatchMessage(state);
    return <View style={styles.column}>
        {watching ? <RoundButton size="small" display="secondary"
            testID="voice-glance-browser-stop-watch" title={t('voicePresence.browser.stopWatch')} onPress={() => feature.stopWatching(selection)} />
            : editing ? <>
                <FieldTextInput value={locator} onChangeText={setLocator} autoCapitalize="none" monospace
                    accessibilityLabel={t('voicePresence.browser.selector')} placeholder={t('voicePresence.browser.selector')} />
                <FieldTextInput value={seconds} onChangeText={setSeconds} inputMode="decimal"
                    accessibilityLabel={t('voicePresence.browser.waitSeconds')} placeholder={t('voicePresence.browser.waitSeconds')} />
                <RoundButton size="small" display="secondary" title={t('voicePresence.browser.watch')}
                    disabled={!locatorValue || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0}
                    onPress={() => {
                        setEditing(false);
                        watch.start(selection, { payload: { locator: locatorValue }, timeoutMs }, randomUUID(), execute);
                    }} />
            </> : <View style={styles.row}><RoundButton size="small" display="secondary"
                title={t('voicePresence.browser.watch')} onPress={() => setEditing(true)} /></View>}
        {message ? <Text variant="meta">{message}</Text> : null}
        <PoliteAccessibilityStatus statusTestID="voice-browser-watch-announcement"
            transitionKey={message || state?.status || 'idle'} announcement={watch.readSpoken() ? '' : message} />
    </View>;
}
