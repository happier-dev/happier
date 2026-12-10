import React from 'react';
import { ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import MaskedView from '@react-native-masked-view/masked-view';
import { Typography } from '@/constants/Typography';
import { Text } from '@/components/ui/text/Text';

const PLUS_PLUS = '++';
const PLUS_PLUS_BASE_STYLE = Object.freeze({ marginLeft: 4, marginTop: 2 });
const PLUS_PLUS_GRADIENT_COLORS = ['#8B5CF6', '#EC4899', '#F59E0B', '#10B981'] as const;
const PLUS_PLUS_GRADIENT_START = Object.freeze({ x: 0, y: 0 });
const PLUS_PLUS_GRADIENT_END = Object.freeze({ x: 1, y: 0 });

interface PlusPlusProps {
    fontSize: number;
    style?: ViewStyle;
}

export const PlusPlus: React.FC<PlusPlusProps> = ({ fontSize, style }) => {
    const containerStyle = React.useMemo(
        () => (style ? [PLUS_PLUS_BASE_STYLE, style] : PLUS_PLUS_BASE_STYLE),
        [style],
    );
    const maskElement = React.useMemo(
        () => (
            <Text style={{
                fontSize: fontSize * 0.8,
                ...Typography.logo(),
                fontWeight: 'bold',
            }}>
                {PLUS_PLUS}
            </Text>
        ),
        [fontSize],
    );
    const gradientStyle = React.useMemo(() => ({ width: 30, height: fontSize }), [fontSize]);

    return (
        <MaskedView
            style={containerStyle}
            maskElement={maskElement}
        >
            <LinearGradient
                colors={PLUS_PLUS_GRADIENT_COLORS}
                start={PLUS_PLUS_GRADIENT_START}
                end={PLUS_PLUS_GRADIENT_END}
                style={gradientStyle}
            />
        </MaskedView>
    );
};
