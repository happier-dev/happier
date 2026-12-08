import { StyleSheet } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';

/** A Machine fact that is an identifier (id, path, pid, port, version) in a row's detail: the meta role in mono. */
export const machineIdentifierStyles = StyleSheet.create((theme) => ({
  identifier: {
    ...Typography.variant('meta'),
    ...Typography.mono(),
    color: theme.colors.text.secondary,
  },
}));
