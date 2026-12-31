import * as React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { EXPERIMENT_PATH_METRICS as M, layoutExperimentPath } from './experimentPathLayout';
import { isExperimentTryRefused, type ExperimentView } from './experimentView';

const SIZE = { width: 560, height: 420, topRoom: 24 } as const;

/** The same path, small and without words, for a row of a list. */
export const ExperimentMiniPath = React.memo(function ExperimentMiniPath(props: Readonly<{ view: ExperimentView }>) {
    const { theme } = useUnistyles();
    const layout = React.useMemo(() => layoutExperimentPath(props.view, SIZE), [props.view]);
    const ink = theme.colors.text.primary;
    if (!layout || layout.unmeasured) return null;
    return (
        <View style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Svg viewBox={`-8 0 ${SIZE.width + 24} ${layout.groundY + 8}`} width="100%" height="100%">
            {layout.steps.map((step) => (
                <React.Fragment key={step.id}>
                    <Rect x={step.x} y={step.y} width={step.width} height={layout.groundY - step.y} fill={ink} fillOpacity={step.best ? 0.2 : 0.09} />
                    <Path d={`M${step.x} ${step.y}l${M.depthX} ${-M.depthY * 1.6}h${step.width}l${-M.depthX} ${M.depthY * 1.6}z`} fill={ink} fillOpacity={step.best ? 1 : 0.26} />
                </React.Fragment>
            ))}
            {layout.posts.map((post) => post.y === null ? null : (
                <Circle key={post.id} cx={post.x + post.width / 2} cy={post.y} r={11} fill={theme.colors.surface.base} strokeWidth={5}
                    stroke={isExperimentTryRefused(post.item) ? theme.colors.state.danger.textForeground : theme.colors.text.tertiary} />
            ))}
            <Line x1={0} x2={SIZE.width} y1={layout.groundY} y2={layout.groundY} stroke={ink} strokeOpacity={0.2} strokeWidth={3} />
        </Svg></View>
    );
});
