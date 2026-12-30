import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { GlassSurface } from '@/components/ui/glass/GlassSurface';
import { shadowLevelStyle } from '@/shadowElevation';

/** What floats over the Canvas (a shown Run's bar, the zoom): the floating material with its rim and its lift (lab `--wc-float`). */
export function WorkflowFloatingBar(props: Readonly<{
  radius: number;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}>): React.ReactElement {
  const { theme } = useUnistyles();
  const corners = { borderRadius: props.radius };
  return (
    <View style={[corners, shadowLevelStyle(theme.colors.shadowLevels[4])]}>
      <GlassSurface surfaceGroup="floating" finishRole="floating" floatingRim={RIM} style={[corners, props.style]}>
        {props.children}
      </GlassSurface>
    </View>
  );
}

const RIM = { border: 'modal' } as const;
