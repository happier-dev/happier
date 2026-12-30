import type { ValueRefV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

const styles = StyleSheet.create((theme) => ({
  value: {
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
}));

export function SpecialValueRefText({ valueRef }: Readonly<{
  valueRef: Extract<ValueRefV1, { t: 'template' | 'sessionAttested' }>;
}>) {
  return (
    <Text variant="body" numberOfLines={1} style={styles.value}>
      {valueRef.t === 'template' ? valueRef.template : valueRef.field}
    </Text>
  );
}
