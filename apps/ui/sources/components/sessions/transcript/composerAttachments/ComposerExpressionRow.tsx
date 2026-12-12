import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { formatExpressionFallbackV1 } from '@happier-dev/protocol/expressions/expressionRefV1';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { LinkedGifView } from '@/components/expressions/LinkedGifView';
import { useExactPackAssetUris } from '@/components/expressions/useExactPackAssetUris';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import { resolvePublicPackAssetStoreReference } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { Text } from '@/components/ui/text/Text';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { resolveTranscriptMessageServerId } from '../source/resolveTranscriptMessageServerId';
import type { TranscriptComposerExpression } from './messageComposerAttachments';

export type ComposerExpressionRowProps = Readonly<{
  sessionId: string;
  serverId?: string | null;
  messageId: string;
  expressions: readonly TranscriptComposerExpression[];
}>;

/**
 * The core presenter for posted expressions (`COMPOSER_EXPRESSION_ATTACHMENT_V1`) in a committed Session row.
 * A sticker or custom emoji opens its exact pack member through the exact-asset reader under the Session
 * Home's Account and keeps its authored `:label:` until then or when it cannot be opened; a linked GIF is
 * resolved by the media-source owner (`LinkedGifView`). Generic plugin attachments never reach this row.
 */
export const ComposerExpressionRow = React.memo(
  (props: ComposerExpressionRowProps) => {
    if (props.expressions.length === 0) return null;
    return <ComposerExpressionList {...props} />;
  },
);

function ComposerExpressionList(props: ComposerExpressionRowProps) {
  const styles = stylesheet;
  const { theme } = useUnistyles();
  const router = useRouter();
  const packRefs = React.useMemo(
    () =>
      props.expressions.flatMap(({ expression }) =>
        expression.kind === 'pack_asset' ? [expression] : [],
      ),
    [props.expressions],
  );
  const homeServerId =
    packRefs.length > 0
      ? resolveTranscriptMessageServerId(
          props.sessionId,
          props.serverId,
          getAppliedActiveServerSnapshot().serverId,
        )
      : null;
  const { binding } = useServerCredentialAccountScopeBinding(homeServerId);
  const uris = useExactPackAssetUris(packRefs, binding);
  const stickerSize = React.useMemo(
    () => ({
      width: theme.space.s48 + theme.space.s24,
      height: theme.space.s48 + theme.space.s24,
    }),
    [theme.space.s24, theme.space.s48],
  );

  return (
    <View style={styles.row}>
      {props.expressions.map(({ instanceId, expression }) => {
        const testID = `transcript-composer-expression:${props.messageId}:${instanceId}`;
        if (expression.kind === 'linked_gif') {
          return (
            <View key={instanceId} style={styles.gif}>
              <LinkedGifView testID={testID} expression={expression} />
            </View>
          );
        }
        const uri = uris.get(packAssetKey(expression));
        const listing = resolvePublicPackAssetStoreReference(expression);
        const content = uri ? (
          <MediaPicture
            testID={listing ? undefined : testID}
            kind="image"
            uri={uri}
            size={stickerSize}
            fit="contain"
            accessibilityLabel={expression.label}
          />
        ) : (
          <Text
            testID={listing ? undefined : testID}
            selectable={!listing}
            style={styles.label}
          >
            {formatExpressionFallbackV1(expression)}
          </Text>
        );
        if (!listing) return <React.Fragment key={instanceId}>{content}</React.Fragment>;
        return (
          <HappierPressable
            key={instanceId}
            testID={testID}
            accessibilityRole="link"
            accessibilityLabel={expression.label}
            onPress={() => router.push(buildStoreListingRoute(listing))}
          >
            {content}
          </HappierPressable>
        );
      })}
    </View>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: theme.space.s8,
    marginTop: theme.space.s8,
    maxWidth: '100%',
    minWidth: 0,
  },
  gif: {
    maxWidth: '100%',
    minWidth: 0,
  },
  label: {
    color: theme.colors.text.secondary,
  },
}));
