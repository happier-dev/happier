import type { ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

export function DeploymentTelemetryToolbar(props: Readonly<{
  tabs: ReactNode;
  status: ReactNode;
  controls: ReactNode;
}>) {
  return (
    <View style={styles.bar}>
      {props.tabs}
      <View style={styles.barEnd}>
        {props.status}
        {props.controls}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The tabs measure the whole available line. The width of their visible subset never feeds back into that measurement.
  bar: { gap: theme.space.s8 },
  barEnd: {
    flexDirection: 'row',
    flexWrap: 'wrap-reverse',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: theme.space.s8,
  },
}));
