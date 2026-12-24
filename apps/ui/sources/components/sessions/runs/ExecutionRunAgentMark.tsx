import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Icon, type IconName } from '@/components/ui/icons/Icon';

const stylesheet = StyleSheet.create(() => ({
    // The mark stands on its own: no border, fill or tile behind it (user ruling 2026-09-30; DESIGN-6
    // P5). The box keeps its size so a header's geometry holds whichever mark the catalog supplies.
    tile: {
        alignItems: 'center',
        justifyContent: 'center',
    },
}));

/**
 * The glyph alone, at exactly `size`: a list row's or a menu's icon, whose column sets the size. Without a
 * catalog mark it is the object's kind glyph.
 */
export const AgentMarkGlyph = React.memo((props: Readonly<{ agentId: string | null; size: number; iconName?: IconName }>) => {
    const { theme } = useUnistyles();
    return props.agentId !== null && hasAgentIconMark(props.agentId, theme)
        ? <AgentIcon agentId={props.agentId} size={props.size} />
        : <Icon name={props.iconName ?? 'sparkle'} size={props.size} color={theme.colors.text.secondary} />;
});

/**
 * The Agent behind a Run, drawn with the mark its catalog entry contributes. Generic UI never
 * branches on Agent ids: the catalog decides whether a mark exists; without one the tile keeps a
 * neutral glyph rather than a blank space.
 */
export const ExecutionRunAgentMark = React.memo((props: Readonly<{
    agentId: string | null;
    /** The tile's side; the mark is drawn at a little over half of it. */
    size: number;
    testID?: string;
    /** The object's existing kind glyph when it has no Agent mark. */
    iconName?: IconName;
}>) => {
    return (
        <View
            testID={props.testID}
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            style={[stylesheet.tile, { width: props.size, height: props.size, borderRadius: Math.round(props.size * 0.3) }]}
        >
            <AgentMarkGlyph agentId={props.agentId} iconName={props.iconName} size={Math.round(props.size * 0.56)} />
        </View>
    );
});
