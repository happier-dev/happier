import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { CompanionNoDragRegion } from '@/components/companion/interaction/CompanionNoDragRegion';
import { VoiceHoldControl } from '@/components/voice/attempt/VoiceHoldButton';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { VoiceCompactTranscript } from './VoiceCompactTranscript';
import { VoiceMark } from './VoiceMark';
import { VOICE_PRESENCE_NO_DRAG_PROPS } from './VoicePresenceFloat';
import { VoiceStatusLine } from './VoiceStatusLine';
import { resolveVoiceUnnamedFailure } from './resolveVoicePresenceCaption';
import { VoiceTransport } from './VoiceTransport';
import { VoiceReadAloudGlyph, VoiceReadAloudStatus, VoiceReadAloudStop, type VoiceReadAloud } from './VoiceReadAloud';
import { resolveVoicePresenceReadAloud } from './resolveVoicePresenceReadAloud';

import { VoiceIslandAnatomy, VOICE_ISLAND_DESKTOP, VOICE_ISLAND_MARK_SLOT, VOICE_ISLAND_PHONE } from './voicePresenceAnatomy';
export { VOICE_ISLAND_DESKTOP, VOICE_ISLAND_PHONE } from './voicePresenceAnatomy';

/**
 * The floating island (§4.3): Mark · Status line · the last line said · Transport, on the floating
 * chrome material. It owns placement-free content only — the shared float host moves it.
 *
 * - The **mark** is the call's toggle: a tap ends it (the dots regather into the microphone).
 * - The **middle** opens the Voice section anchored to the island.
 * - **Mute** and **End** are their own controls; a drag never starts on them.
 */
export const VoiceIsland = React.memo(function VoiceIsland(props: Readonly<{
    voice: VoiceAttemptControlProjection;
    phone: boolean;
    width: number;
    /** The open Voice section's anchor, and whether it is showing. */
    anchorRef: React.RefObject<View | null>;
    sectionOpen: boolean;
    onOpenSection: () => void;
    shouldSuppressPress: () => boolean;
    /** Called once a press on the mark is a hold to talk, so the float it stands in stays where it is. */
    onHoldStart?: () => void;
    /** Read-aloud: outside a call the island shows only the reading and its Stop; during one, Stop joins the transport. */
    readAloud?: VoiceReadAloud;
    testID?: string;
}>): React.ReactElement {
    const styles = stylesheet;
    const { voice, readAloud } = props;
    const reading = resolveVoicePresenceReadAloud(voice, readAloud);
    const height = props.phone ? VOICE_ISLAND_PHONE.height : VOICE_ISLAND_DESKTOP.height;
    const markSize = props.phone ? VOICE_ISLAND_PHONE.mark : VOICE_ISLAND_DESKTOP.mark;
    const testID = props.testID ?? 'voice-island';
    const suppress = props.shouldSuppressPress;
    const holds = useLocalSetting('voiceHoldToTalkEnabled') && voice.canHoldToTalk;
    const beginHoldToTalk = useEventCallback(() => {
        const held = suppress() ? null : voice.beginHoldToTalk();
        if (held) props.onHoldStart?.();
        return held;
    });
    const onMark = React.useCallback(() => {
        if (suppress()) return;
        voice.onPrimaryAction();
    }, [suppress, voice]);
    const onOpenSection = props.onOpenSection;
    const onBody = React.useCallback(() => {
        if (suppress()) return;
        onOpenSection();
    }, [onOpenSection, suppress]);
    if (reading?.alone) {
        return (
            <View ref={props.anchorRef} collapsable={false} style={{ width: props.width, height }}>
                <VoiceIslandAnatomy
                    testID={`${testID}-read-aloud`}
                    width={props.width}
                    height={height}
                    mark={<VoiceReadAloudGlyph size="island" />}
                    body={<View style={styles.body}><VoiceReadAloudStatus phase={reading.readAloud.phase} size="island" /></View>}
                    transport={<CompanionNoDragRegion {...VOICE_PRESENCE_NO_DRAG_PROPS}>
                        <VoiceReadAloudStop readAloud={reading.readAloud} size="island" testID={`${testID}-read-aloud-stop`} />
                    </CompanionNoDragRegion>}
                />
            </View>
        );
    }
    return (
        <View ref={props.anchorRef} collapsable={false} style={{ width: props.width, height }}>
            <VoiceIslandAnatomy
                testID={testID}
                width={props.width}
                height={height}
                // A mark that talks while it is held never moves the island: with a mouse or a finger on the web its
                // press is no drag at all, natively the hold takes the press from the drag (`onHoldStart`).
                mark={<View {...(holds ? VOICE_PRESENCE_NO_DRAG_PROPS : null)}><VoiceHoldControl testID={`${testID}-mark`} onPress={onMark}
                    beginHoldToTalk={holds ? beginHoldToTalk : undefined}>
                    {(press) => (
                        <HappierPressable
                            testID={`${testID}-mark`}
                            accessibilityRole="button"
                            accessibilityLabel={voice.primaryActionLabel ?? t('voicePresence.talkWithVoice')}
                            accessibilityHint={[voice.primaryActionHint, holds ? t('voicePresence.holdToTalkHint') : null].filter(Boolean).join(' ') || undefined}
                            // The capsule's inset on the left and half the gap to the body on the right bound the reach.
                            hitReach={{ left: 4, right: 5 }}
                            style={[styles.mark, { width: VOICE_ISLAND_MARK_SLOT, height: VOICE_ISLAND_MARK_SLOT, marginVertical: (height - VOICE_ISLAND_MARK_SLOT) / 2 }]}
                            {...press}
                        >
                            <VoiceMark voice={voice} size={markSize} />
                        </HappierPressable>
                    )}
                </VoiceHoldControl></View>}
                body={<Pressable
                    testID={`${testID}-body`}
                    accessibilityRole="button"
                    accessibilityLabel={t('voicePresence.containerA11y', { status: voice.statusLabel })}
                    accessibilityHint={t('voicePresence.showConversation')}
                    aria-expanded={props.sectionOpen}
                    onPress={onBody}
                    style={styles.body}
                >
                    {reading
                        ? <VoiceReadAloudStatus phase={reading.readAloud.phase} size="island" testID={`${testID}-read-aloud-status`} />
                        : <VoiceStatusLine voice={voice} size="island" />}
                    {/* Such a failure already reads its reason over both lines. */}
                    {!reading && resolveVoiceUnnamedFailure(voice) ? null : <VoiceCompactTranscript voice={voice} />}
                </Pressable>}
                transport={<CompanionNoDragRegion {...VOICE_PRESENCE_NO_DRAG_PROPS}>
                    <VoiceTransport voice={voice} readAloud={readAloud} size="island" testID={`${testID}-transport`} />
                </CompanionNoDragRegion>}
            />
        </View>
    );
});

const stylesheet = StyleSheet.create({
    mark: {
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    body: {
        flex: 1,
        minWidth: 0,
        justifyContent: 'center',
        gap: 1,
        alignSelf: 'stretch',
    },
});
