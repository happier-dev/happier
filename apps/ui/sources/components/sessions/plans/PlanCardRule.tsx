import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

/** How far a line inside the plan's card reaches out to the card's own edge. A card framed by somebody else leaves it at zero. */
export const PlanCardEdge = React.createContext(0);

/** One part of the card below a line that runs from edge to edge. */
export function PlanCardRule({ children, style, testID }: Readonly<{ children: React.ReactNode; style?: ViewStyle | readonly (ViewStyle | null)[]; testID?: string }>) {
    const edge = React.useContext(PlanCardEdge);
    return <View testID={testID} style={[stylesheet.rule, style, { marginHorizontal: -edge, paddingHorizontal: edge }]}>{children}</View>;
}

const stylesheet = StyleSheet.create((theme) => ({
    rule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default, paddingTop: theme.space.s12 },
}));
