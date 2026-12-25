import * as React from 'react';
import { Platform, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { PLANET_PALETTES, planetLightForProgress } from '@happier-dev/brand/planet';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useSetupBlockPanelWidth } from '@/components/ui/setupBlocks/SetupBlockGrid';
import { SetupSteps, type SetupStep } from '@/components/ui/setupBlocks/SetupSteps';
import { Text } from '@/components/ui/text/Text';
import { VoiceMarkArt, type VoiceMarkEvent } from '@/components/voice/presence/VoiceMark';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { VoiceServiceGallery, type VoiceServiceTile } from '@/voice/settings/panels/VoiceServiceGallery';
import { isDesktopHost } from '@/utils/platform/desktopHost';

import type { VoiceSetupFacts } from './voiceSetupFacts';
import { isVoiceSetupFailed, readVoiceSetupLight } from './voiceSetupPresentation';
import { resolveVoiceSetupHeardPhrase } from './voiceSetupHeardPhrase';
import { VoiceSetupTryPhrase } from './VoiceSetupTryPhrase';

/** Below this width the planet sits above the steps (lab SBp) instead of beside them (SB). */
const SIDE_BY_SIDE_MIN_WIDTH_PX = 600;
const PLANET_SIDE_PX = 168;
/** Narrow (popover, phone sheet): the planet stands beside the title as the block's mark (lab T1/TB). */
const PLANET_STACKED_PX = 44;
const PLANET_COLUMN_PX = 200;

/** What the open block shows. Every fact is derived by its owner; the panel only lays it out. */
export type VoiceSetupPanelModel = Readonly<{
    /** m-core's facts: each step's state (done · current · upcoming · blocked · working) and the counts. */
    facts: VoiceSetupFacts;
    /** The chosen service's name (step 1 done), or null while none is chosen. */
    serviceTitle: string | null;
    serviceTiles: readonly VoiceServiceTile[];
    /** The readiness owner's reason and recovery wording, localized; null while it is unknown. */
    readiness: Readonly<{ reason: string | null; action: string | null }> | null;
    /** A retained Try attempt supplies the status and heard words. */
    tryLive: boolean;
    /** Why the retained attempt failed, in the attempt owner's words. */
    tryFailure?: string | null;
    canStart: boolean;
    startRefusal?: VoiceAttemptControlProjection['startRefusal'];
    /** The first genuine turn completed setup here: the planet's dots gather once (lab SD). */
    firstSuccess?: VoiceMarkEvent | null;
    /** The resolved `voice.toggle` binding (rebindable), or null where there is no keyboard. */
    shortcutLabel: string | null;
    /** The machine that holds the service's speech models, when it runs on one: step 2 names it once ready. */
    speechModelsMachine?: string | null;
}>;

export type VoiceSetupPanelActions = Readonly<{
    onSelectService: (serviceId: string) => void;
    onRecover: () => void;
    onAllowMicrophone: () => void;
    /** Null where the platform has no settings deep link (web). */
    onOpenSystemSettings: (() => void) | null;
    onTry: () => void;
    onDone: () => void;
    onOpenSettings: () => void;
    onClose: () => void;
}>;

/**
 * "Set up voice" grown in place (lab `voice-moments` SB–SD): the Daybreak planet whose Light is how
 * many steps are really done, beside the four steps in the one numbered-step anatomy (`SetupSteps`).
 * A step that is already true is drawn done and never asked; only the current step asks for
 * something. Nothing here acquires the microphone, starts a provider or downloads: each action is a
 * press, routed to the owner that does it. `renderTry` is the live try (status and heard words).
 */
export const VoiceSetupPanel = React.memo(function VoiceSetupPanel(props: Readonly<{
    testID: string;
    model: VoiceSetupPanelModel;
    actions: VoiceSetupPanelActions;
    renderTry?: React.ReactNode;
}>) {
    const styles = stylesheet;
    const hinted = useSetupBlockPanelWidth();
    const [width, setWidth] = React.useState<number | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = event.nativeEvent.layout.width;
        if (Number.isFinite(next) && next > 0) setWidth((current) => (current === next ? current : next));
    }, []);
    const laidOut = width ?? hinted ?? SIDE_BY_SIDE_MIN_WIDTH_PX;
    const sideBySide = laidOut >= SIDE_BY_SIDE_MIN_WIDTH_PX;
    const { model, actions } = props;
    const { facts } = model;
    // The first reply completes setup while the call is still live: the card stays on the Try step until the
    // call ends (lab T1), so "Voice is ready" never titles a sheet whose conversation is still running.
    const complete = facts.complete && !model.tryLive;
    const [changingService, setChangingService] = React.useState(false);

    const failed = isVoiceSetupFailed(facts) || Boolean(model.tryFailure);
    const lightProgress = readVoiceSetupLight(facts);
    const light = React.useMemo(() => planetLightForProgress(lightProgress), [lightProgress]);
    const daybreak = useDaybreakWash();

    const steps = React.useMemo(
        () => facts.steps.map((step) => buildStep(step, model, actions, {
            changingService,
            onChangeService: () => setChangingService(true),
            onServiceChosen: (id: string) => {
                setChangingService(false);
                actions.onSelectService(id);
            },
            renderTry: props.renderTry,
            sideBySide,
        })),
        [actions, changingService, facts.steps, model, props.renderTry, sideBySide],
    );

    // The title and its outcome share one edge beside the planet: in the head of a narrow card (lab T1), at the top
    // of the steps' own column in a wide one (lab SB).
    const head = (
        <>
            <Text accessibilityRole="header" style={styles.title}>
                {complete ? t('voiceMoments.setupDoneTitle') : t('voiceMoments.setupPanelTitle')}
            </Text>
            <Text style={styles.description}>
                {complete ? t('voiceMoments.setupDoneBody') : t('voiceMoments.setupDescription')}
            </Text>
        </>
    );

    return (
        <View testID={props.testID} onLayout={onLayout} style={[styles.root, sideBySide ? null : styles.rootStacked]} accessibilityLabel={complete ? t('voiceMoments.setupDoneTitle') : t('voiceMoments.setupPanelTitle')}>
            {daybreak && sideBySide ? <View pointerEvents="none" style={[styles.wash, daybreak]} /> : null}
            <View style={sideBySide ? styles.sideBySide : styles.stacked}>
                <View style={sideBySide ? styles.visualSide : styles.visualStacked}>
                    <VoiceMarkArt
                        pose={failed ? 'shade' : 'ready'}
                        light={light}
                        event={model.firstSuccess}
                        // One planet moves at a time: while the first try runs, the live Voice presence
                        // carries the atmosphere, so the setup planet keeps its readiness light, still.
                        still
                        size={sideBySide ? PLANET_SIDE_PX : PLANET_STACKED_PX}
                        testID={`${props.testID}.planet`}
                    />
                    {sideBySide ? null : <View style={styles.headStacked}>{head}</View>}
                </View>
                <View style={styles.body}>
                    {sideBySide ? head : null}
                    {complete ? (
                        <>
                            {/* The description already says tap starts and ends; only the keyboard shortcut adds a fact. */}
                            {model.shortcutLabel ? (
                                <View style={styles.gestures}>
                                    <GestureHint keyLabel={model.shortcutLabel} meaning={t('voiceMoments.setupGestureAnywhere')} />
                                </View>
                            ) : null}
                            <View style={styles.footer}>
                                <RoundButton
                                    testID={`${props.testID}.done`}
                                    size="small"
                                    title={t('voiceMoments.setupDoneAction')}
                                    onPress={actions.onDone}
                                />
                                <RoundButton
                                    testID={`${props.testID}.settings`}
                                    size="small"
                                    display="secondary"
                                    title={t('voiceMoments.setupSettingsAction')}
                                    onPress={actions.onOpenSettings}
                                />
                            </View>
                        </>
                    ) : (
                        <>
                            <View style={styles.steps}>
                                <SetupSteps testID={`${props.testID}.steps`} steps={steps} />
                            </View>
                            {model.tryLive && !model.tryFailure ? (
                                // In the call the try is already the conversation; Done leaves the card and the call
                                // goes on (End stays with the call). Its first reply finishes setup (lab T1).
                                <View style={styles.stepsFooter}>
                                    <Text style={styles.footerNote}>{t('voiceMoments.setupInCallNote')}</Text>
                                    <RoundButton
                                        testID={`${props.testID}.done`}
                                        size="small"
                                        display="secondary"
                                        title={t('voiceMoments.setupDoneAction')}
                                        onPress={facts.complete ? actions.onDone : actions.onClose}
                                    />
                                </View>
                            ) : (
                                // The block can be left at any step; nothing is sent before the person speaks (lab TB/T1).
                                <View style={styles.stepsFooter}>
                                    <Text style={styles.footerNote}>{t('voiceMoments.setupFooterNote')}</Text>
                                    <RoundButton
                                        testID={`${props.testID}.notNow`}
                                        size="small"
                                        display="inverted"
                                        title={t('voiceMoments.setupNotNow')}
                                        onPress={actions.onClose}
                                    />
                                </View>
                            )}
                        </>
                    )}
                </View>
            </View>
            <View style={styles.close}>
                <IconButton
                    testID={`${props.testID}.close`}
                    iconName="x"
                    variant="plain"
                    size={24}
                    iconSize={13}
                    accessibilityLabel={t('voiceMoments.setupClose')}
                    tooltip={t('voiceMoments.setupClose')}
                    onPress={actions.onClose}
                />
            </View>
        </View>
    );
});

type StepContext = Readonly<{
    changingService: boolean;
    onChangeService: () => void;
    onServiceChosen: (id: string) => void;
    renderTry: React.ReactNode;
    sideBySide: boolean;
}>;

/**
 * SetupSteps draws done · current · upcoming, and `waiting` for a step that needs the reader: a
 * blocked step (the microphone turned off, a service that needs fixing) takes the rail's attention
 * mood instead of a neutral numeral (lab TS). Working is the current step's quiet mood.
 */
function stepMarker(state: VoiceSetupFacts['steps'][number]['state']): 'done' | 'current' | 'upcoming' | 'waiting' {
    if (state === 'blocked') return 'waiting';
    return state === 'done' || state === 'upcoming' ? state : 'current';
}

/** The step being worked on, in any of its moods: the only one that asks for anything. */
function isCurrentStep(state: VoiceSetupFacts['steps'][number]['state']): boolean {
    return state !== 'done' && state !== 'upcoming';
}

function buildStep(
    step: VoiceSetupFacts['steps'][number],
    model: VoiceSetupPanelModel,
    actions: VoiceSetupPanelActions,
    context: StepContext,
): SetupStep {
    const testID = `voice-setup.step.${step.id}`;
    switch (step.id) {
        case 'service': {
            const choosing = isCurrentStep(step.state) || context.changingService;
            if (choosing) {
                return {
                    key: step.id,
                    testID,
                    state: 'current',
                    title: t('voiceMoments.setupServiceTitle'),
                    detail: t('voiceMoments.setupServiceDetail'),
                    body: (
                        <View style={stylesheet.gallery}>
                            <VoiceServiceGallery
                                tiles={model.serviceTiles}
                                offSelected={false}
                                presentation="setup"
                                onSelect={context.onServiceChosen}
                                onSelectOff={() => {}}
                            />
                        </View>
                    ),
                };
            }
            if (step.state !== 'done') {
                return { key: step.id, testID, state: stepMarker(step.state), title: t('voiceMoments.setupServiceTitle') };
            }
            // Done collapses to one line: the chosen service, what it uses, and Change (lab SC).
            const chosen = model.serviceTiles.find((tile) => tile.selected);
            return {
                key: step.id,
                testID,
                state: 'done',
                title: (
                    <View>
                        <Text style={stylesheet.doneTitle}>
                            {model.serviceTitle ?? t('voiceMoments.setupServiceTitle')}
                        </Text>
                        <Text style={stylesheet.doneDetail}>
                        {chosen?.subtitle ? `${chosen.subtitle} · ` : ''}
                        <Text
                            testID={`${testID}.change`}
                            accessibilityRole="button"
                            onPress={context.onChangeService}
                            style={stylesheet.inlineLink}
                        >
                            {t('voiceMoments.setupChange')}
                        </Text>
                    </Text>
                    </View>
                ),
            };
        }
        case 'readiness': {
            if (step.state === 'done') {
                return {
                    key: step.id,
                    testID,
                    state: 'done',
                    title: model.speechModelsMachine
                        ? t('voiceMoments.setupReadinessDoneOnMachine', { machine: model.speechModelsMachine })
                        : t('voiceMoments.setupReadinessDone'),
                };
            }
            const current = isCurrentStep(step.state);
            const reason = model.readiness?.reason ?? (current ? t('voiceMoments.setupReadinessUnknown') : undefined);
            const action = model.readiness?.action ?? t('voiceMoments.setupReadinessCheck');
            return {
                key: step.id,
                testID,
                state: stepMarker(step.state),
                title: model.serviceTitle
                    ? t('voiceMoments.setupReadinessTitle', { service: model.serviceTitle })
                    : t('voiceMoments.setupReadinessTitleGeneric'),
                detail: current ? reason : undefined,
                // An install keeps going on its own owner; the step finishes by itself when it does.
                body: current && step.state !== 'working' ? (
                    <RoundButton testID={`${testID}.recover`} size="small" title={action} onPress={actions.onRecover} />
                ) : undefined,
            };
        }
        case 'microphone': {
            if (step.state === 'done') return { key: step.id, testID, state: 'done', title: t('voiceMoments.setupMicrophoneDone') };
            const current = isCurrentStep(step.state);
            // No microphone connected: nothing was denied, so say so and check again on press.
            if (step.state === 'blocked' && model.facts.microphonePermission === 'unavailable') {
                return {
                    key: step.id,
                    testID,
                    state: stepMarker(step.state),
                    title: t('voiceMoments.setupMicrophoneMissingTitle'),
                    detail: current ? t('voiceMoments.setupMicrophoneMissingDetail') : undefined,
                    body: current ? (
                        <RoundButton
                            testID={`${testID}.checkAgain`}
                            size="small"
                            leading={<MicGlyph />}
                            title={t('voiceMoments.setupMicrophoneCheckAgain')}
                            onPress={actions.onAllowMicrophone}
                        />
                    ) : undefined,
                };
            }
            const denied = step.state === 'blocked';
            // A browser or the Linux app has no system settings to open (the producer passes none): the way back is the
            // site's own microphone permission, and Check again asks for it through the same request.
            const siteBlocked = denied && !actions.onOpenSystemSettings;
            return {
                key: step.id,
                testID,
                state: stepMarker(step.state),
                title: denied ? t('voiceMoments.setupMicrophoneDeniedTitle') : t('voiceMoments.setupMicrophoneTitle'),
                detail: !current ? undefined
                    : siteBlocked ? (isDesktopHost() ? undefined : t('voiceMoments.setupMicrophoneDeniedDetailSite'))
                        : denied ? t('voiceMoments.setupMicrophoneDeniedDetail') : t('voiceMoments.setupMicrophoneDetail'),
                body: !current ? undefined : denied ? (
                    actions.onOpenSystemSettings ? (
                        <RoundButton
                            testID={`${testID}.openSettings`}
                            size="small"
                            title={t('voiceMoments.setupOpenSystemSettings')}
                            onPress={actions.onOpenSystemSettings}
                        />
                    ) : (
                        <RoundButton
                            testID={`${testID}.checkAgain`}
                            size="small"
                            leading={<MicGlyph />}
                            title={t('voiceMoments.setupMicrophoneCheckAgain')}
                            onPress={actions.onAllowMicrophone}
                        />
                    )
                ) : (
                    <RoundButton
                        testID={`${testID}.allow`}
                        size="small"
                        leading={<MicGlyph />}
                        title={t('voiceMoments.setupMicrophoneAction')}
                        onPress={actions.onAllowMicrophone}
                    />
                ),
            };
        }
        case 'first_turn': {
            // While the call runs the try stays in its doing state, even once its first reply completes it.
            if (model.tryLive && context.renderTry) {
                return {
                    key: step.id,
                    testID,
                    // A failed try is named by its cause, with the attempt's own recovery beneath (lab TS).
                    state: model.tryFailure ? 'failed' : 'current',
                    title: model.tryFailure ?? t('voiceMoments.setupTryTitle'),
                    body: context.renderTry,
                };
            }
            if (step.state === 'done') return { key: step.id, testID, state: 'done', title: t('voiceMoments.setupTryDone') };
            const current = isCurrentStep(step.state);
            return {
                key: step.id,
                testID,
                state: stepMarker(step.state),
                title: t('voiceMoments.setupTryTitle'),
                // The phrase card says what to do; the detail line speaks only when Start is refused.
                detail: current ? model.startRefusal?.reason : undefined,
                body: current ? (
                        <>
                            {/* The card is the action: pressing the phrase starts the try (lab T1). */}
                            <VoiceSetupTryPhrase
                                testID={`${testID}.phrase`}
                                heard={resolveVoiceSetupHeardPhrase(t('voiceMoments.setupTryPhrase'), null)}
                                start={{ label: t('voiceMoments.setupTryAction'), disabled: !model.canStart, onPress: actions.onTry }}
                            />
                            {model.startRefusal ? <RoundButton
                                testID={`${testID}.recover`}
                                size="small"
                                title={model.startRefusal.actionLabel}
                                onPress={model.startRefusal.onRecover}
                            /> : null}
                        </>
                ) : undefined,
            };
        }
    }
}

/**
 * The wide panel's daybreak (lab SB–SD, home-index `.hi-qrp::before`): Brand's Horizon atmosphere as a wash
 * that bleeds from the panel's corner and fades out, with no edge of its own. The narrow card has no room for it
 * and stays on its own surface (lab T1). Web CSS only; native leaves the planet on the panel's surface.
 */
function useDaybreakWash(): ViewStyle | null {
    const { theme } = useUnistyles();
    const horizon = PLANET_PALETTES[(theme as { dark?: boolean }).dark ? 'dark' : 'light'].horizon;
    return React.useMemo(() => (Platform.OS === 'web'
        ? { backgroundImage: `radial-gradient(520px 260px at 0% 0%, ${horizon.atmosphereColor}, ${horizon.backgroundColorTransparent} 70%)` } as ViewStyle
        : null), [horizon]);
}

function MicGlyph() {
    const { theme } = useUnistyles();
    return <Icon name="microphone" size={14} color={theme.colors.button.primary.tint} />;
}

/** "Tap · start · end": the key in the text's own weight, its meaning quieter. */
function GestureHint(props: Readonly<{ keyLabel: string; meaning: string }>) {
    const styles = stylesheet;
    return (
        <View style={styles.gesture}>
            <View style={styles.key}>
                <Text style={styles.keyLabel}>{props.keyLabel}</Text>
            </View>
            <Text style={styles.gestureMeaning}>{props.meaning}</Text>
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        position: 'relative',
        paddingTop: 22,
        paddingBottom: 22,
        paddingLeft: 22,
        paddingRight: theme.space.s24,
    },
    // Phone (lab SBp): the panel's own gutter tightens to the page's.
    rootStacked: {
        paddingTop: theme.space.s16,
        paddingBottom: 18,
        paddingLeft: theme.space.s16,
        paddingRight: theme.space.s16,
    },
    sideBySide: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 28,
    },
    stacked: {
        gap: theme.space.s8,
    },
    wash: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
    },
    visualSide: {
        width: PLANET_COLUMN_PX,
        alignSelf: 'flex-start',
        alignItems: 'center',
        gap: theme.space.s10,
        paddingTop: theme.space.s10,
    },
    visualStacked: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s12,
    },
    headStacked: {
        flex: 1,
        minWidth: 0,
    },
    body: {
        flex: 1,
        minWidth: 0,
    },
    title: {
        ...Typography.default('semiBold'),
        fontSize: 18,
        lineHeight: 24,
        letterSpacing: -0.2,
        color: theme.colors.text.primary,
        paddingRight: 28,
    },
    description: {
        ...Typography.default(),
        ...happierPageTextMetrics('pageDescription'),
        marginTop: theme.space.s4,
        maxWidth: 460,
        color: theme.colors.text.secondary,
    },
    steps: {
        marginTop: theme.space.s16,
    },
    stepsFooter: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        marginTop: 18,
    },
    footerNote: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowDescription'),
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.tertiary,
    },
    gallery: {
        alignSelf: 'stretch',
        flexGrow: 1,
        flexBasis: '100%',
    },
    doneTitle: {
        ...Typography.default('medium'),
        ...happierPageTextMetrics('rowTitle'),
        paddingTop: 1,
        color: theme.colors.text.secondary,
    },
    doneDetail: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowDescription'),
        marginTop: theme.space.s2,
        color: theme.colors.text.secondary,
    },
    inlineLink: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
        textDecorationLine: 'underline',
    },
    gestures: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 18,
        marginTop: 14,
    },
    gesture: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    key: {
        paddingHorizontal: theme.space.s6,
        paddingVertical: 1,
        borderRadius: 6,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.strong,
        backgroundColor: theme.colors.surface.inset,
    },
    keyLabel: {
        ...Typography.default('semiBold'),
        ...happierPageTextMetrics('rowDescription'),
        color: theme.colors.text.primary,
    },
    gestureMeaning: {
        ...Typography.default(),
        ...happierPageTextMetrics('rowDescription'),
        color: theme.colors.text.secondary,
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s8,
        marginTop: 18,
    },
    close: {
        position: 'absolute',
        top: 10,
        right: 10,
        zIndex: 1,
    },
}));
