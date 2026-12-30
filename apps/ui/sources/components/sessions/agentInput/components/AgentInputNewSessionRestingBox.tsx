import * as React from 'react';
import { Dimensions, Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { themeSurfaceDataSet } from '@happier-dev/plugin-sdk/ui';
import { useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';

import { useAtmosphereBandBoundary } from '@/components/atmosphere/atmosphereBandBoundary';
import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { isGlassComposerSurface } from '../composerSurfaceStyle';
import { computeNewSessionComposerCardMaxHeight } from '../inputMaxHeight';
import { instrumentStripStyles } from '../instrumentStrip/instrumentStripStyles';
import {
    AGENT_INPUT_FIELD_CONTAINER_STYLE,
    AGENT_INPUT_FIELD_PADDING_Y,
    AGENT_INPUT_NATIVE_FIELD_PADDING_Y,
    NEW_SESSION_RESTING_RAILS_HEIGHT_PX,
    resolveAgentInputBandStyle,
    resolveAgentInputFieldContainerRhythmStyle,
    resolveAgentInputPanelPaddingTop,
    resolveAgentInputPhonePanelPaddingX,
    useAgentInputFieldRhythm,
    resolveAgentInputPanelInnerShadowStyle,
    resolveAgentInputPanelLayoutStyle,
    resolveAgentInputPanelMaterial,
    resolveAgentInputPanelShadowStyle,
    resolveAgentInputPhonePanelLayoutStyle,
    resolveNewSessionOutcomeSlotStyle,
} from './agentInputChromeStyles';

const FIELD_PADDING_Y = Platform.OS === 'web' ? AGENT_INPUT_FIELD_PADDING_Y : AGENT_INPUT_NATIVE_FIELD_PADDING_Y;

/** The room a draft's words get before the resting card stands as tall as the live embedded card may. */
export function useNewSessionRestingTextMaxHeight(): number | undefined {
    const { theme } = useUnistyles();
    const rhythm = useAgentInputFieldRhythm();
    const phone = useIsMobileLayoutWidth();
    // Read, not subscribed: a keyboard's height never redraws the resting box.
    const cardMaxHeight = computeNewSessionComposerCardMaxHeight({ mode: 'wizard', viewportHeight: Dimensions.get('window').height });
    if (cardMaxHeight === undefined) return undefined;
    return cardMaxHeight - resolveAgentInputPanelPaddingTop(phone ? resolveAgentInputPhonePanelPaddingX(theme) : theme.space.s8, rhythm)
        - rhythm.chipRailGap - NEW_SESSION_RESTING_RAILS_HEIGHT_PX - 2 * (rhythm.containerPaddingY + FIELD_PADDING_Y);
}

/** The New Session field and its resting chrome, without the full editor or live controls. */
export function AgentInputNewSessionRestingBox(props: Readonly<{ input: React.ReactNode; trailing?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const boundary = useAtmosphereBandBoundary();
    const glass = isGlassComposerSurface({ setting: useSetting('composerSurfaceStyle') });
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const inputSurface = { surface: 'composer', part: 'input', state: 'default' } as const;
    // The live composer's rhythm for this pointer, so opening the field never moves its line or its rails.
    const rhythm = useAgentInputFieldRhythm();
    const phone = useIsMobileLayoutWidth();
    const textMaxHeight = useNewSessionRestingTextMaxHeight();
    const rhythmStyles = React.useMemo(() => ({
        panel: { paddingTop: resolveAgentInputPanelPaddingTop(phone ? resolveAgentInputPhonePanelPaddingX(theme) : theme.space.s8, rhythm) },
        prompt: { maxHeight: textMaxHeight === undefined ? undefined : textMaxHeight + 2 * FIELD_PADDING_Y },
        rails: { height: rhythm.chipRailGap + NEW_SESSION_RESTING_RAILS_HEIGHT_PX },
    }), [phone, rhythm, textMaxHeight, theme]);
    return (<>
        <View testID="new-session-composer-band" ref={boundary?.ref} onLayout={boundary?.onLayout} collapsable={false} style={styles.band}>
            <View style={[instrumentStripStyles.root, styles.fullWidth]} />
            <View style={[styles.fullWidth, glass ? styles.shadowGlass : styles.shadow]}>
                <GlassSurface
                    testID="agent-input-material-surface"
                    themeSurface={{ surface: 'composer', part: 'root', state: 'default' }}
                    {...resolveAgentInputPanelMaterial({ theme, glass })}
                    style={[styles.panel, phone ? styles.phonePanel : null, rhythmStyles.panel, glass ? styles.innerShadow : null]}
                >
                    <View {...{ dataSet: themeSurfaceDataSet(inputSurface.surface, inputSurface.part, inputSurface.state) }}
                        style={[styles.field, resolveAgentInputFieldContainerRhythmStyle(rhythm), surfaceOverridesEnabled ? themeSurfaceStyles.surface(inputSurface) : null]}>
                        <View style={styles.line}>
                            <View style={[styles.prompt, rhythmStyles.prompt]}>
                                {props.input}
                            </View>
                            {props.trailing ? <View style={styles.trailing}>{props.trailing}</View> : null}
                        </View>
                    </View>
                    <View style={rhythmStyles.rails} />
                </GlassSurface>
            </View>
        </View>
        <View style={styles.outcome} />
    </>);
}

const styles = StyleSheet.create((theme) => ({
    band: resolveAgentInputBandStyle(theme),
    outcome: resolveNewSessionOutcomeSlotStyle(theme),
    fullWidth: { width: '100%' },
    shadow: resolveAgentInputPanelShadowStyle(theme, false),
    shadowGlass: resolveAgentInputPanelShadowStyle(theme, true),
    panel: resolveAgentInputPanelLayoutStyle(theme),
    phonePanel: resolveAgentInputPhonePanelLayoutStyle(theme),
    innerShadow: resolveAgentInputPanelInnerShadowStyle(theme),
    field: AGENT_INPUT_FIELD_CONTAINER_STYLE,
    // A draft on several lines keeps the trailing word on its first one.
    line: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', columnGap: theme.space.s8 },
    trailing: { paddingVertical: FIELD_PADDING_Y },
    prompt: {
        flex: 1,
        minWidth: 0,
        paddingVertical: FIELD_PADDING_Y,
    },
}));
