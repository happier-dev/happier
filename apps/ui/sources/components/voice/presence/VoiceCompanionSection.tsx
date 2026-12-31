import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { SessionCompanionItemFrame } from '@/components/sessions/companion/SessionCompanionItemFrame';
import { PluginSurfaceFocusEligibilityProvider, useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useIsNearViewport, type NearViewportSpan, type NearViewportTracker } from '@/components/widgets/nearViewport';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { useVoiceSurfaceModel } from '@/components/voice/surface/useVoiceSurfaceModel';
import { useVoiceTransportAvailability } from '@/components/voice/attempt/useVoiceTransportAvailability';
import { t } from '@/text';
import { useVoiceSessionSnapshot } from '@/voice/session/voiceSession';
import {
    canDismissVoiceSessionFailedAttempt,
    getVoiceSessionEndedAttempt,
    subscribeToVoiceSessionEndedAttempt,
} from '@/voice/session/voiceSessionStore';

import { VoiceGlance } from './VoiceGlance';
import { useVoiceReadAloud } from './VoiceReadAloud';
import { useVoiceTargetOnScreen } from './VoiceTargetIdentity';
import { registerVoiceCompanionSection, reportVoiceCompanionSectionOnScreen } from './voiceCompanionSectionReveal';

const SURFACE_PROPS_PRESENTED = Object.freeze({ variant: 'sidebar' as const, isPresented: true as const });
const SURFACE_PROPS_HIDDEN = Object.freeze({ variant: 'sidebar' as const, isPresented: false as const });

/**
 * The Companion's Voice section (§4.3): while a conversation runs it leads the Companion beside
 * whatever session is open, in every presence mode — status, the latest turns, the handoff and
 * Mute · Interrupt · End. It is a section of the Companion (the same item frame and ⋯ menu as its
 * neighbours), not another floating container.
 *
 * After a clean End it stays as "Voice ended" with the way back to the conversation, until the next
 * start or a dismiss. A failed conversation stays with its recovery controls. The surface model
 * and its transcript subscription only mount when there is an attempt to present.
 */
export const VoiceCompanionSection = React.memo(function VoiceCompanionSection(props: Readonly<{
    testID?: string;
    onReveal?: () => boolean;
    tracker: NearViewportTracker;
}>): React.ReactElement | null {
    const { showControls } = useVoiceTransportAvailability();
    const snapshot = useVoiceSessionSnapshot();
    const ended = React.useSyncExternalStore(
        subscribeToVoiceSessionEndedAttempt,
        getVoiceSessionEndedAttempt,
        getVoiceSessionEndedAttempt,
    ) !== null;
    if (!showControls || (snapshot.status === 'disconnected' && !ended && !canDismissVoiceSessionFailedAttempt(snapshot))) return null;
    return <VoiceCompanionSectionPresentation tracker={props.tracker} testID={props.testID ?? 'voice-companion-section'} onReveal={props.onReveal} />;
});

function VoiceCompanionSectionPresentation(props: Readonly<{ tracker: NearViewportTracker; testID: string; onReveal?: () => boolean }>) {
    const [span, setSpan] = React.useState<NearViewportSpan | null>(null);
    // A hidden tab stays mounted with its layout; nothing in it is on screen.
    const active = useLayoutPresentationActive();
    const nearViewport = useIsNearViewport(props.tracker, span);
    const presented = active && nearViewport;
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { y, height } = event.nativeEvent.layout;
        setSpan((current) => current?.top === y && current.height === height ? current : { top: y, height });
    }, []);
    React.useEffect(() => presented ? reportVoiceCompanionSectionOnScreen() : undefined, [presented]);
    // Keep the model, turns and semantic pose mounted; only presentation demand changes on scroll.
    // Hidden tabs suspend transcript subscription/merge work via `tabPresented={active}`.
    return <View onLayout={onLayout} testID={`${props.testID}-presentation`}>
        <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
            <VoiceCompanionSectionRuntime testID={props.testID} tabPresented={active} onReveal={active ? props.onReveal : undefined} />
        </PluginSurfaceFocusEligibilityProvider>
    </View>;
}

function VoiceCompanionSectionRuntime(props: Readonly<{ testID: string; tabPresented: boolean; onReveal?: () => boolean }>): React.ReactElement | null {
    const router = useRouter();
    const model = useVoiceSurfaceModel(props.tabPresented ? SURFACE_PROPS_PRESENTED : SURFACE_PROPS_HIDDEN);
    const readAloud = useVoiceReadAloud();
    const voice = model?.attemptControl ?? null;
    const conversationOnScreen = useVoiceTargetOnScreen(voice?.openConversationSessionAddress);
    const canOpenConversation = voice?.canOpenConversation === true && !conversationOnScreen;
    const onOpenConversation = voice?.onOpenConversation;
    // A clean end and a failed start are both acknowledged from the section's menu, beside its remedies.
    const onDismissEnded = voice?.ended ? voice.onDismissEnded
        : voice?.canDismissFailedAttempt === true && voice.recoveryAvailable ? voice.onDismissFailedAttempt : undefined;
    const actions = React.useMemo<readonly ItemAction[]>(() => [
        ...(canOpenConversation && onOpenConversation
            ? [{ id: 'open-conversation', title: t('voicePresence.openConversation'), icon: 'arrow-square-out' as const, onPress: onOpenConversation }]
            : []),
        { id: 'voice-settings', title: t('voicePresence.settings'), icon: 'gear' as const, onPress: () => router.push(SETTINGS_ROUTES.voice as never) },
        ...(onDismissEnded ? [{ id: 'dismiss', title: t('voicePresence.dismiss'), icon: 'x' as const, onPress: onDismissEnded }] : []),
    ], [canOpenConversation, onDismissEnded, onOpenConversation, router]);

    // A container's caption reveals this section instead of opening a popover copy: one ring that
    // answers "where did it go?", once, then still.
    const [revealCount, setRevealCount] = React.useState(0);
    const onReveal = props.onReveal;
    React.useEffect(() => model && onReveal ? registerVoiceCompanionSection(() => {
        if (!onReveal()) return false;
        setRevealCount((count) => count + 1);
        return true;
    }) : undefined, [model !== null, onReveal]);

    if (!model) return null;
    return (
        <SessionCompanionItemFrame label={t('voicePresence.title')} actions={actions} testID={props.testID}>
            {(accessory) => (
                <VoiceGlance
                    model={model}
                    presentation="companion"
                    readAloud={readAloud}
                    menu={accessory}
                    fresh={revealCount}
                    testID={`${props.testID}-glance`}
                />
            )}
        </SessionCompanionItemFrame>
    );
}
