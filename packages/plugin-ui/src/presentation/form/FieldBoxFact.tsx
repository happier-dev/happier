import { View } from 'react-native';

import type { HappierUiTheme } from '../../environment/types.js';
import { HAPPIER_TONE_COLOR_TOKEN, type HappierTone } from '../semantics.js';
import { HappierStatusDot } from '../status/StatusDot.js';
import { HappierText } from '../text/Text.js';
import { useHappierTypeRoleStyle } from '../text/typeRole.js';
import { HAPPIER_FIELD_BOX_GEOMETRY } from './fieldBoxMetrics.js';

/**
 * One quiet fact a closed select keeps about its chosen value, before the chevron: "default", "Free", "Uses 2 of 3",
 * or a state ("● Online", with `state` naming the dot's tone). It qualifies the value; it never replaces it.
 */
export type HappierFieldFact = Readonly<{
  text: string;
  /** A state the fact names: a dot in that tone before the words. */
  state?: HappierTone;
}>;

/** The fact's drawing, shared by every select trigger that draws the one field box. */
export function HappierFieldBoxFact(props: Readonly<{ fact: HappierFieldFact; theme: HappierUiTheme; testID?: string }>) {
  const { fact, theme } = props;
  const meta = useHappierTypeRoleStyle('meta', theme);
  return (
    <View
      testID={props.testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
        gap: HAPPIER_FIELD_BOX_GEOMETRY.factDotGapPx,
        marginRight: HAPPIER_FIELD_BOX_GEOMETRY.factTrailingInsetPx,
      }}
    >
      {fact.state === undefined ? null : (
        <HappierStatusDot
          color={theme.colors[HAPPIER_TONE_COLOR_TOKEN[fact.state]]}
          {...(props.testID === undefined ? {} : { testID: `${props.testID}.state` })}
        />
      )}
      <HappierText accessible={false} numberOfLines={1} style={{ ...meta, color: theme.colors.mutedText }}>
        {fact.text}
      </HappierText>
    </View>
  );
}
