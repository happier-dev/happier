import type { ReactNode } from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

/** The head of the Telemetry tab: its tabs, what they are read by, and the quiet line about them, on one left edge. */
export function DeploymentTelemetryToolbar(props: Readonly<{
  tabs: ReactNode;
  status: ReactNode;
  controls: ReactNode;
}>) {
  return (
    <View style={styles.bar}>
      {props.tabs}
      {props.controls ? <View style={styles.line}>{props.controls}</View> : null}
      {props.status ? <View style={styles.line}>{props.status}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The tabs measure the whole available line. The width of their visible subset never feeds back into that measurement.
  bar: { gap: theme.space.s8 },
  // Each line takes its content's width and gives way at the bar's: a sentence wraps there, it never leaves the page.
  line: { alignSelf: 'flex-start', maxWidth: '100%', minWidth: 0 },
}));
