import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

/**
 * Specimen of a flow step's cause block (lab machine-pick-1204 o-fail): the real `SurfaceStateCard` `cause` line at a
 * flow sheet's content width, for the typed refusal and its retry, as the one-off flow's step says a refused read.
 */
export default function FlowCauseScreen() {
  const { theme } = useUnistyles();
  if (!isDevRouteEnabled()) return null;
  return (
    <View
      testID="dev-flow-cause"
      style={{
        flex: 1,
        backgroundColor: theme.colors.surface.base,
        padding: theme.space.s24,
      }}
    >
      <View
        testID="dev-flow-cause.column"
        style={{ width: 512, maxWidth: '100%', gap: theme.space.s24 }}
      >
        <SurfaceStateCard
          testID="dev-flow-cause.read"
          kind="error"
          size="line"
          lineLayout="cause"
          title="Choices didn’t load"
          reason="fathom has 10 sandboxes running, its limit on Pro. Stop one on Vercel, or pick a smaller plan’s account."
          diagnosticCode="managed_start_refused"
          action={{ label: 'Try again', onPress: () => {} }}
        />
        <SurfaceStateCard
          testID="dev-flow-cause.bare"
          kind="error"
          size="line"
          lineLayout="cause"
          title="Couldn’t create the machine"
          action={{ label: 'Try again', onPress: () => {} }}
        />
      </View>
    </View>
  );
}
