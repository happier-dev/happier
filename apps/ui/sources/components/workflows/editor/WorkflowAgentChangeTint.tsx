import * as React from 'react';
import { Animated, Platform, StyleSheet as NativeStyleSheet, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';

/** On the Canvas a changed step stands out from afar: a ring round its card and a "Changed" tag on its edge (lab docked:workflow). */
function WorkflowAgentChangeCardMark(props: Readonly<{ blockId: string }>) {
    const { theme } = useUnistyles();
    const ink = theme.colors.accent.blue;
    return <View testID={`workflow-agent-change:${props.blockId}`} accessibilityLabel={t('workflows.authoring.changedByAgent')} pointerEvents="none"
        style={[NativeStyleSheet.absoluteFill, { borderRadius: theme.borderRadius.xl, boxShadow: `0 0 0 1.5px ${ink}` }]}>
        <View style={{ position: 'absolute', top: -theme.space.s10, right: theme.space.s10, flexDirection: 'row', alignItems: 'center',
            gap: theme.space.s4, paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s2,
            borderRadius: 999, backgroundColor: ink }}>
            <Icon name="sparkle" size={ICON_SIZE.xxs} color={theme.colors.surface.base} />
            <Text variant="micro" emphasis="semiBold" style={{ color: theme.colors.surface.base }}>{t('sideChat.agentEdit.changed')}</Text>
        </View>
    </View>;
}

/** What marks a step the agent changed: a tint on its List row, a ring and a tag on its Canvas card. */
export function WorkflowAgentChangeTint(props: Readonly<{ blockId: string; onCard?: boolean }>) {
    return props.onCard ? <WorkflowAgentChangeCardMark blockId={props.blockId} /> : <WorkflowAgentChangeRowTint blockId={props.blockId} />;
}

/** A retained, geometry-free tint; its lifetime is the revision owner's, not a timer. */
function WorkflowAgentChangeRowTint(props: Readonly<{ blockId: string }>) {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const [opacity] = React.useState(() => new Animated.Value(reducedMotion ? 0.12 : 0));
    const tintStyle = React.useMemo(
        () => [NativeStyleSheet.absoluteFill, { opacity, backgroundColor: theme.colors.text.primary }],
        [opacity, theme.colors.text.primary],
    );
    React.useEffect(() => {
        if (reducedMotion) { opacity.setValue(0.12); return; }
        const animation = Animated.timing(opacity, { toValue: 0.12, duration: motionTokens.durationMs.fast, useNativeDriver: Platform.OS !== 'web' });
        animation.start();
        return () => animation.stop();
    }, [opacity, reducedMotion]);
    return <Animated.View
        testID={`workflow-agent-change:${props.blockId}`}
        accessibilityLabel={t('workflows.authoring.changedByAgent')}
        pointerEvents="none"
        style={tintStyle} />;
}
