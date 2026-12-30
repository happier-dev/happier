import { StyleSheet } from 'react-native-unistyles';
import { formatExpressionFallbackV1, type PackAssetExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';

import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { Text } from '@/components/ui/text/Text';

const packGlyphSize = { width: 18, height: 18 };

export function PackEmojiGlyph(props: Readonly<{
  expression: PackAssetExpressionRefV1;
  assetUri?: string | null;
  testID?: string;
}>) {
  const label = formatExpressionFallbackV1(props.expression);
  return props.assetUri ? (
    <MediaPicture testID={props.testID} kind="image" uri={props.assetUri} size={packGlyphSize} accessibilityLabel={label} />
  ) : (
    <Text testID={props.testID} variant="meta" style={styles.label} numberOfLines={1}>{label}</Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  label: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
