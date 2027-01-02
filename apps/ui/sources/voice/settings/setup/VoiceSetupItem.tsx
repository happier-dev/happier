import * as React from 'react';
import { resolveMicrophoneSettingsOpener } from '@/utils/platform/microphonePermissions';
import { VoiceConversationActionOutputSchemas, VoiceSetupMicrophonePermissionActionResultSchema } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { resolveVoiceConversationsMode } from '@happier-dev/protocol/voice/settings/providerSelection';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import type { SetupBlockItem } from '@/components/ui/setupBlocks/SetupBlockGrid';
import { SetupBlockTile } from '@/components/ui/setupBlocks/SetupBlockTile';
import {
    useVoiceAttemptControl,
    VOICE_ATTEMPT_IDLE_TARGET_GLOBAL,
    type VoiceAttemptControlProjection,
    type VoiceAttemptIdleTarget,
} from '@/components/voice/attempt/useVoiceAttemptControl';
import { VoiceMarkArt } from '@/components/voice/presence/VoiceMark';
import { VoiceQuotaActions } from '@/components/voice/presence/VoiceQuotaActions';
import { VoiceTransport } from '@/components/voice/presence/VoiceTransport';
import { registerVoiceSetupPresentation } from '@/components/voice/presence/voiceCompanionSectionReveal';
import {
    useVoiceSurfaceCanonicalTranscript,
    useVoiceSurfaceConversationBinding,
    useVoiceSurfaceLocalCapturePartial,
} from '@/components/voice/surface/useVoiceSurfaceConversationState';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { useIsTablet } from '@/utils/platform/responsive';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useHomeHubArtifactLayout } from '@/components/hub/layout/useHomeHubArtifactLayout';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { useActiveServerAccountScope, useSetting } from '@/sync/domains/state/storage';
import { useSessionPendingMessages } from '@/sync/store/hooks';
import { stripMarkdown } from '@/utils/sessions/messageUtils';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t, usePreferredLanguage } from '@/text';
import {
    checkMicrophonePermission,
    readMicrophonePermissionState,
    type MicrophonePermissionState,
} from '@/utils/platform/microphonePermissions';
import { useVoiceHomeConversationAddress } from '@/voice/persistence/useVoiceHomeConversationAddress';
import { useHappierVoiceMinutes } from '@/voice/minutes/happierVoiceMinutes';
import { useVoiceConversationsReadinessModel } from '@/voice/settings/panels/VoiceProviderSection';
import { resolveVoiceProviderReadinessPresentation, translateVoiceReadiness } from '@/voice/settings/panels/voiceProviderReadinessPresentation';
import { useVoiceExecutionMachinePresentation } from '@/voice/credentials/useExecutionMachinePresentation';
import { useVoiceSettingsReadinessInputs } from '@/voice/settings/useVoiceSettingsReadinessInputs';
import { useVoiceSettingsMutable } from '@/voice/settings/useVoiceSettingsMutable';
import { resolveVoiceSettingsRecoveryTarget } from '@/voice/settings/voiceSettingsRouteFocus';
import { recoverVoiceSettingsReadiness } from '@/voice/settings/voiceSettingsRecovery';
import { useVoiceProviderDeclarationDemand } from '@/voice/registry/useVoiceProviderDeclarationDemand';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';
import { voiceConversationModeLabel } from '@/voice/settings/voiceConversationModeLabel';
import { useVoiceProviderRegistryRevision } from '@/voice/registry/useVoiceProviderRegistryRevision';
import { useVoiceSessionSnapshot } from '@/voice/session/voiceSession';
import { getVoiceSessionActiveAccountScope } from '@/voice/session/voiceSessionStore';
import { resolveVoicePresentedProviderId } from '@/voice/settings/resolveVoiceProviderId';

import { useFinishedVoiceCall } from './useFinishedVoiceCall';
import { useVoiceSetupConversationMessages, useVoiceSetupDismissed, useVoiceSetupItem, VOICE_SETUP_STEP_ID } from './useVoiceSetupItem';
import { VoiceSetupPanel, type VoiceSetupPanelActions, type VoiceSetupPanelModel } from './VoiceSetupPanel';
import { hasRetainedVoiceInputAndReply, readVoiceSetupTryTurn, type VoiceSetupFacts } from './voiceSetupFacts';
import { isVoiceSetupFailed, readVoiceSetupNextStep } from './voiceSetupPresentation';
import { resolveVoiceSetupHeardPhrase } from './voiceSetupHeardPhrase';
import { VoiceSetupTryPhrase } from './VoiceSetupTryPhrase';
import { subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

const voiceProviderRegistry = createDefaultVoiceProviderRegistry();

/**
 * "Set up voice" as a Get set up block (lab `voice-moments` SA–SV): one item, two hosts — Home's Get
 * set up and the top of Settings → Voice. Facts and dismissal are m-core's `useVoiceSetupItem`;
 * readiness is the Conversations readiness owner the service gallery uses, so the two cannot
 * disagree. The tile reads passively (no machine is asked because a page opened); the open panel
 * may refresh the selected service's machine facts. Null once Voice is set up (unless its panel is
 * open, so the person sees the done state) or when the person hid it.
 */
type VoiceSetupBlockInput = Readonly<{
    layout: 'card' | 'row' | 'wide';
    span?: SetupBlockItem['span'];
    /** Unfolded over the work from the composer mark (lab T1): it answers setup open/close first. */
    inPlace?: boolean;
    /** What Try starts: the composer's own target when unfolded there (lab T1), otherwise Global Voice. */
    attemptTarget?: VoiceAttemptIdleTarget;
}>;
type VoiceSetupSharedReadiness = Readonly<{
    inputs: ReturnType<typeof useVoiceSettingsReadinessInputs>;
    readinessModel: ReturnType<typeof useVoiceConversationsReadinessModel>;
}>;
type VoiceSetupPresentation = Readonly<{
    panelOpen: boolean;
    setPanelOpen: (open: boolean) => void;
}>;

export function useVoiceSetupBlock(input: VoiceSetupBlockInput): SetupBlockItem | null {
    const [panelOpen, setPanelOpen] = React.useState(false);
    return useOwnedVoiceSetupBlock(input, { panelOpen, setPanelOpen });
}

function useOwnedVoiceSetupBlock(input: VoiceSetupBlockInput, presentation: VoiceSetupPresentation) {
    const { panelOpen } = presentation;
    useVoiceProviderDeclarationDemand(panelOpen);
    const [voiceSettings, setVoiceSettings] = useVoiceSettingsMutable();
    const inputs = useVoiceSettingsReadinessInputs(voiceSettings, { purpose: 'conversation', probeMachine: panelOpen });
    const readinessModel = useVoiceConversationsReadinessModel({
        voice: voiceSettings,
        setVoice: setVoiceSettings,
        happierVoiceSupported: inputs.happierVoiceSupported,
        hostedVoiceUnavailableCause: inputs.hostedVoiceUnavailableCause,
        localAvailability: inputs.localAvailability,
        executionMachineId: inputs.executionMachine.machineId,
        executionMachineSelectedId: inputs.executionMachine.selectedMachineId,
        executionMachineSelectionKind: inputs.executionMachine.selectionKind,
        // The closed tile shows the selected service only; the open panel's gallery projects every service.
        rowScope: panelOpen ? 'all' : 'selected',
        autoCheckReadiness: panelOpen ? 'localAgent' : undefined,
    });
    return usePresentedVoiceSetupBlock(input, presentation, { inputs, readinessModel });
}

function usePresentedVoiceSetupBlock(input: VoiceSetupBlockInput, presentation: VoiceSetupPresentation, shared: VoiceSetupSharedReadiness): SetupBlockItem | null {
    const { panelOpen, setPanelOpen } = presentation;
    const { inputs, readinessModel } = shared;
    const voiceSettings = readinessModel.voice;
    const language = usePreferredLanguage();
    const router = useRouter();
    const voiceEnabled = useFeatureEnabled('voice');
    const accountScope = useActiveServerAccountScope();
    const { executeValue } = useMountedActionExecution(accountScope);
    const readiness = readinessModel.selectedProviderReadiness ?? null;
    const microphone = useObservedMicrophonePermission(executeValue);
    const homeConversationSessionAddress = useVoiceHomeConversationAddress();
    const voice = useVoiceAttemptControl(input.attemptTarget ?? VOICE_ATTEMPT_IDLE_TARGET_GLOBAL);
    const conversationSessionAddress = voice.conversationSessionAddress ?? voice.targetSessionAddress
        ?? homeConversationSessionAddress
        ?? (input.attemptTarget?.kind === 'session' ? input.attemptTarget.sessionAddress : null);
    const shortcutLabel = useKeyboardShortcutLabel('voice.toggle') ?? null;
    const phone = !useIsTablet();
    // m-core's owner: the facts and the dismissal. The block is built here from its facts.
    const setup = useVoiceSetupItem({
        providerId: voiceSettings.providerId ?? null,
        readiness,
        microphonePermission: microphone.permission,
        conversationSessionAddress,
    });
    const firstSuccess = voice.firstSuccessEvent ?? null;
    const mode = resolveVoiceConversationsMode(voiceSettings, voiceProviderRegistry);
    const serviceTitle = mode ? voiceConversationModeLabel(mode) : null;
    const selectedProviderTitle = readinessModel.serviceTiles.find((tile) => tile.selected)?.title ?? null;
    const readinessText = React.useMemo(() => {
        if (!readiness) return null;
        const presented = resolveVoiceProviderReadinessPresentation(readiness, translateVoiceReadiness, selectedProviderTitle ?? undefined);
        return { reason: presented.reason, action: presented.action };
    }, [readiness, selectedProviderTitle, language]);

    const recoveryAction = readiness?.recoveryAction ?? 'open_provider_settings';
    const { dismiss } = setup;
    const { allow } = microphone;
    // Try only ever starts: a conversation already running (anywhere) is never ended from setup.
    const tryIt = useEventCallback(() => {
        if (!voice.live && voice.canStart) voice.onToggle();
    });
    const closePanel = useEventCallback(() => {
        fireAndForget(executeValue('ui.voice_global.setup.close', {}), { tag: 'VoiceSetup.close' });
    });
    const actions = React.useMemo((): VoiceSetupPanelActions => ({
        onSelectService: readinessModel.selectService,
        onRecover: () => recoverVoiceSettingsReadiness(recoveryAction, (action) => {
            const target = resolveVoiceSettingsRecoveryTarget(action, voiceSettings.providerId, readiness?.role, voiceSettings);
            if (target) router.push(target);
        }, { selectedAgent: readiness?.selectedAgent, navigate: href => router.push(href as Parameters<typeof router.push>[0]) },
        () => readiness ? readinessModel.retryReadinessCheck(readiness) : false),
        onAllowMicrophone: allow,
        onOpenSystemSettings: resolveMicrophoneSettingsOpener() === null ? null : () => {
            fireAndForget(executeValue('ui.voice_global.setup.system_settings.open', {}), { tag: 'VoiceSetup.systemSettings' });
        },
        onTry: tryIt,
        onDone: () => {
            fireAndForget((async () => {
                const result = VoiceConversationActionOutputSchemas['ui.voice_global.setup.close'].parse(
                    await executeValue('ui.voice_global.setup.close', {}));
                if (result.status === 'completed') await dismiss();
            })(), { tag: 'VoiceSetup.done' });
        },
        onClose: closePanel,
        onOpenSettings: () => router.push(SETTINGS_ROUTES.voice as never),
    }), [allow, closePanel, dismiss, executeValue, readiness, readinessModel.retryReadinessCheck, readinessModel.selectService, recoveryAction, router, tryIt, voiceSettings]);

    // Step 2 names its fact once ready: where the speech models live, when the service keeps them on a machine.
    const executionMachinePresentation = useVoiceExecutionMachinePresentation();
    const speechModelsMachine = inputs.requiresDaemonModels ? executionMachinePresentation.machineLabel : null;
    const tryFailure = voice.surfaceState === 'error' ? voice.captionLabel : null;
    const model = React.useMemo((): VoiceSetupPanelModel => ({
        facts: setup.facts,
        serviceTitle,
        serviceTiles: readinessModel.serviceTiles,
        readiness: readinessText,
        tryLive: voice.live,
        tryFailure,
        canStart: voice.canStart,
        startRefusal: voice.startRefusal,
        firstSuccess,
        // The chord is shown where there is a keyboard to press it.
        shortcutLabel: phone ? null : shortcutLabel,
        speechModelsMachine,
    }), [firstSuccess, phone, readinessModel.serviceTiles, readinessText, serviceTitle, setup.facts, shortcutLabel, speechModelsMachine, tryFailure, voice.live, voice.canStart, voice.startRefusal]);

    const registerPresentation = React.useCallback<NonNullable<SetupBlockItem['registerPresentation']>>(({ open, close }) => registerVoiceSetupPresentation((expanded) => {
        if (!(expanded ? open() : close())) return false;
        setPanelOpen(expanded);
        return true;
    }, { inPlace: input.inPlace }), [input.inPlace, setPanelOpen]);
    const openPanel = useEventCallback(() => {
        fireAndForget(executeValue('ui.voice_global.setup.open', {}), { tag: 'VoiceSetup.open' });
    });
    const renderTile = React.useCallback(() => (
        <VoiceSetupTile layout={input.layout} facts={setup.facts} onOpen={openPanel} onDismiss={dismiss} />
    ), [dismiss, input.layout, openPanel, setup.facts]);
    const renderPanel = React.useCallback(() => (
        <VoiceSetupPanel testID="hub-setup.voice:setup" model={model} actions={actions}
            renderTry={tryFailure
                // The step's title says why it stopped, so only the recovery and the dismissal remain.
                ? (
                    <>
                        {voice.quotaRecovery ? <VoiceSetupQuotaActions
                            onSwitched={voice.onDismissFailedAttempt}
                            onResume={voice.onResumeAfterTopUp}
                        /> : null}
                        <VoiceTransport voice={voice} size={voice.quotaRecovery ? 'glance' : 'island'} />
                    </>
                )
                : <VoiceSetupTryReadout voice={voice} />} />
    ), [actions, model, voice]);
    return React.useMemo(() => !voiceEnabled || setup.hidden || (setup.facts.complete && !panelOpen) ? null : {
        id: VOICE_SETUP_STEP_ID,
        span: input.span,
        requestClose: closePanel,
        registerPresentation,
        renderTile,
        renderPanel,
    }, [closePanel, input.span, panelOpen, registerPresentation, renderPanel, renderTile, setup.facts.complete, setup.hidden, voiceEnabled]);
}

function VoiceSetupQuotaActions(props: Pick<React.ComponentProps<typeof VoiceQuotaActions>, 'onSwitched' | 'onResume'>) {
    const minutes = useHappierVoiceMinutes(true);
    return <VoiceQuotaActions minutes={minutes} stopped testID="voice-setup-quota" {...props} />;
}

export const VoiceSetupBlockProjection = React.memo(function VoiceSetupBlockProjection(props: Readonly<{
    layout: VoiceSetupBlockInput['layout'];
    span?: SetupBlockItem['span'];
    shared?: VoiceSetupSharedReadiness;
    presentation?: VoiceSetupPresentation;
    publish: (item: SetupBlockItem | null) => void;
}>) {
    const voiceEnabled = useFeatureEnabled('voice');
    const dismissed = useVoiceSetupDismissed();
    const homeLayout = useHomeHubArtifactLayout();
    // Saved dismissals settle first; a failed Home read retains the owner's visible default layout.
    const dismissalSettled = homeLayout.hasSnapshot || homeLayout.status !== 'loading';
    const observeHistory = voiceEnabled && dismissalSettled && !dismissed && props.shared === undefined;
    const conversation = useVoiceHomeConversationAddress();
    const { messages } = useVoiceSetupConversationMessages(observeHistory ? conversation : null);
    const currentCallComplete = React.useMemo(() => hasRetainedVoiceInputAndReply(messages), [messages]);
    const finishedCall = useFinishedVoiceCall(observeHistory && !currentCallComplete);
    const complete = currentCallComplete || finishedCall;
    const [panelOpen, setPanelOpen] = React.useState(false);
    const presentation = React.useMemo(
        () => props.presentation ?? { panelOpen, setPanelOpen },
        [props.presentation, panelOpen],
    );
    const layoutPresented = useLayoutPresentationActive();
    // The Settings page already projects readiness. Let setup observe current permission there,
    // while Home can use retained history to stay idle until its panel opens.
    const active = voiceEnabled && dismissalSettled && !dismissed && (props.shared !== undefined || !complete || presentation.panelOpen);
    React.useLayoutEffect(() => { if (!active) props.publish(null); }, [active, props.publish]);
    React.useLayoutEffect(() => () => props.publish(null), [props.publish]);
    // Pause live readiness/agent projection while the hosting surface is hidden behind another
    // route (e.g. Search or a pushed Session), retaining the last-published tile so returning
    // to Home never flashes empty.
    if (!active || (!layoutPresented && !presentation.panelOpen)) return null;
    return props.shared
        ? <VoiceSetupSharedProjection {...props} shared={props.shared} presentation={presentation} />
        : <VoiceSetupOwnedProjection {...props} presentation={presentation} />;
});

type VoiceSetupProjectionProps = VoiceSetupBlockInput & Readonly<{
    presentation: VoiceSetupPresentation;
    publish: (item: SetupBlockItem | null) => void;
}>;

const VoiceSetupOwnedProjection = React.memo(function VoiceSetupOwnedProjection(props: VoiceSetupProjectionProps) {
    const item = useOwnedVoiceSetupBlock(props, props.presentation);
    return <VoiceSetupItemPublication item={item} publish={props.publish} />;
});

const VoiceSetupSharedProjection = React.memo(function VoiceSetupSharedProjection(props: VoiceSetupProjectionProps & Readonly<{ shared: VoiceSetupSharedReadiness }>) {
    const item = usePresentedVoiceSetupBlock(props, props.presentation, props.shared);
    return <VoiceSetupItemPublication item={item} publish={props.publish} />;
});

function VoiceSetupItemPublication(props: Readonly<{ item: SetupBlockItem | null; publish: (item: SetupBlockItem | null) => void }>) {
    React.useLayoutEffect(() => { props.publish(props.item); }, [props.item, props.publish]);
    return null;
}

/**
 * The tile at rest: the Voice mark, what is done, and what comes next. At glyph size the readiness
 * light read as a stray crescent beside its peers' line icons, so the tile draws the mark as every
 * other small Voice entry does; the open panel's planet carries the light as steps finish.
 */
export const VoiceSetupTile = React.memo(function VoiceSetupTile(props: Readonly<{
    layout: 'card' | 'row' | 'wide';
    facts: VoiceSetupFacts;
    onOpen: () => void;
    onDismiss: () => void;
}>) {
    const { facts } = props;
    const started = facts.doneCount > 0;
    const next = readVoiceSetupNextStep(facts);
    const title = t('voiceMoments.setupTitle');
    return (
        <SetupBlockTile
            testID="hub-setup.voice"
            layout={props.layout}
            glyph={<VoiceMarkArt pose={isVoiceSetupFailed(facts) ? 'shade' : 'ready'} still size={24} />}
            title={title}
            subtitle={started
                ? t('voiceMoments.setupTileProgress', {
                    done: facts.doneCount,
                    total: facts.total,
                    next: next?.state === 'working' ? t('voiceMoments.setupNextInstalling') : nextLabel(next?.id ?? null),
                })
                : t('voiceMoments.setupTileSubtitle')}
            action={{
                label: started ? t('voiceMoments.setupContinue') : t('voiceMoments.setupStart'),
                testID: 'hub-setup.voice.action',
                onPress: props.onOpen,
            }}
            dismiss={{
                label: t('homeSetup.dismiss', { title }),
                tooltip: t('homeSetup.dismissTooltip'),
                onPress: props.onDismiss,
            }}
        />
    );
});

function nextLabel(next: VoiceSetupFacts['steps'][number]['id'] | null): string {
    switch (next) {
        case 'service': return t('voiceMoments.setupNextService');
        case 'readiness': return t('voiceMoments.setupNextReadiness');
        case 'microphone': return t('voiceMoments.setupNextMicrophone');
        default: return t('voiceMoments.setupNextTry');
    }
}

/**
 * The first try, live (lab T1/SC): the suggested phrase lit by what the recognizer really heard, the
 * microphone line with the call's status and transport (End stays one press away), and the reply.
 * Heard words and the reply come from the conversation's own transcript and Pending input; nothing here recognizes or stores speech.
 */
const VoiceSetupTryReadout = React.memo(function VoiceSetupTryReadout(props: Readonly<{ voice: VoiceAttemptControlProjection }>) {
    const voiceSettings = useSetting('voice');
    const canonicalVoice = React.useMemo(() => voiceSettingsParse(voiceSettings), [voiceSettings]);
    const snapshot = useVoiceSessionSnapshot();
    useVoiceProviderRegistryRevision(voiceProviderRegistry);
    const providerId = resolveVoicePresentedProviderId(snapshot, canonicalVoice, voiceProviderRegistry) ?? 'off';
    const controlSessionId = props.voice.sessionId;
    const { openConversationAddress } = useVoiceSurfaceConversationBinding({
        providerId,
        activeControlSessionId: controlSessionId,
        surfaceSessionId: null,
        voiceSettings,
    });
    const conversation = props.voice.conversationSessionAddress
        ?? (props.voice.live ? openConversationAddress : null)
        ?? props.voice.targetSessionAddress ?? null;
    const { messages } = useVoiceSetupConversationMessages(conversation);
    const scope = useActiveServerAccountScope();
    const attemptScope = getVoiceSessionActiveAccountScope();
    // Stored rows prove their own Home. Live transcript and Pending use bare Session IDs.
    const conversationInHome = conversation && conversation.serverId === scope?.serverId ? conversation : null;
    const canReadLive = props.voice.live && (attemptScope
        ? areServerAccountScopesEqual(attemptScope, scope) && (!conversation || conversationInHome !== null)
        : conversationInHome !== null);
    const liveSessionId = canReadLive ? conversation?.sessionId ?? controlSessionId : null;
    const canonical = useVoiceSurfaceCanonicalTranscript(liveSessionId);
    const controlPartial = useVoiceSurfaceLocalCapturePartial(
        canReadLive && controlSessionId !== liveSessionId ? controlSessionId : null,
    );
    const { messages: pending } = useSessionPendingMessages(conversationInHome?.sessionId ?? '', undefined, scope);
    const turn = React.useMemo(() => {
        const current = readVoiceSetupTryTurn({
            messages, pending, canonical: controlPartial ? [...canonical, controlPartial] : canonical,
            since: props.voice.elapsedStartedAt,
        });
        const reply = current.reply;
        // The reply is a glimpse: the chat beside it renders the full Markdown.
        return { said: current.said, reply: reply ? stripMarkdown(reply) : null };
    }, [messages, pending, props.voice.elapsedStartedAt, canonical, controlPartial]);
    const phrase = t('voiceMoments.setupTryPhrase');
    const heard = React.useMemo(() => resolveVoiceSetupHeardPhrase(phrase, turn.said), [phrase, turn.said]);
    return (
        <VoiceSetupTryPhrase
            testID="voice-setup.try"
            heard={heard}
            microphone={{
                // The capture owner's track name ("MacBook Pro Microphone") while it runs, else the mic state.
                label: props.voice.inputDeviceLabel ?? props.voice.micStateLabel,
                state: props.voice.statusWord,
                phase: props.voice.surfaceState,
                trailing: <VoiceTransport voice={props.voice} size="island" />,
            }}
            reply={turn.reply}
        />
    );
});

/**
 * The microphone permission as the platform reports it, without prompting: read once when the block
 * mounts and again when the app comes back to the foreground (the person may have just allowed it in
 * system settings). `allow` is the only path that prompts, and only on a press.
 */
function useObservedMicrophonePermission(executeValue: ReturnType<typeof useMountedActionExecution>['executeValue']): Readonly<{ permission: MicrophonePermissionState; allow: () => void }> {
    const [permission, setPermission] = React.useState<MicrophonePermissionState>('unknown');
    const read = React.useCallback(() => {
        void checkMicrophonePermission().then((result) => {
            // A passive read cannot see a missing device; keep the answer the last press observed.
            setPermission((current) => {
                const next = readMicrophonePermissionState(result);
                return next === 'unknown' && current === 'unavailable' ? current : next;
            });
        });
    }, []);
    React.useEffect(() => {
        read();
        const subscription = subscribeAppStateChange((state) => {
            if (state === 'active') read();
        });
        return subscription;
    }, [read]);
    const allow = React.useCallback(() => {
        fireAndForget((async () => {
            const result = VoiceSetupMicrophonePermissionActionResultSchema.parse(
                await executeValue('ui.voice_global.setup.microphone.permission.request', {}));
            setPermission(result.permission);
        })(), { tag: 'VoiceSetup.microphone' });
    }, [executeValue]);
    return { permission, allow };
}
