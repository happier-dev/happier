import * as React from 'react';
import Reanimated, {
  useAnimatedStyle,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';

import { workflowRunStyles as styles } from './workflowRunStyles';

/** Draw the completion moment as a single opacity pulse behind the outcome. */
export function WorkflowRunOutcomeEmphasis(
  props: Readonly<{
    active: boolean;
    onTitleEdge: boolean;
    testID: string;
  }>,
) {
  const { active } = props;
  const animatedStyle = useAnimatedStyle(
    () => ({
      opacity: active
        ? withSequence(
          withTiming(1, { duration: reanimatedMotionTokens.durationMs.fast, easing: reanimatedMotionTokens.easing.standard }),
          withTiming(0, { duration: reanimatedMotionTokens.durationMs.slow, easing: reanimatedMotionTokens.easing.standard }),
        )
        : withTiming(0, { duration: reanimatedMotionTokens.durationMs.slow, easing: reanimatedMotionTokens.easing.standard }),
    }),
    [active],
  );
  return (
    <Reanimated.View
      testID={props.testID}
      style={[
        styles.outcomeEmphasis,
        props.onTitleEdge ? styles.outcomeEmphasisOnTitleEdge : null,
        animatedStyle,
      ]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
