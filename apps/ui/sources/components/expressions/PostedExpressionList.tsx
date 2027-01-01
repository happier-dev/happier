import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { formatExpressionFallbackV1, type ExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { ComposerAttachmentPresentationV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import { resolvePublicPackAssetStoreReference, type PublicPackListing } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { LinkedGifView } from './LinkedGifView';
import { PackListingCallout } from './PackListingCallout';
import { PackEmojiGlyph } from './PackEmojiGlyph';
import { useExactPackAssetUris } from './useExactPackAssetUris';

export type PostedExpression = Readonly<{
  key: string;
  testID: string;
  expression: ExpressionRefV1;
  expressionItemType?: ComposerAttachmentPresentationV1['expressionItemType'];
}>;

/**
 * Posted pack emoji use the existing glyph. Stickers and GIFs are their own pictures in Sessions and Discussions. A
 * sticker opens its exact pack member under the reader's Account and keeps its authored `:label:` until then or when
 * it cannot be opened; a linked GIF is resolved by the media-source owner (`LinkedGifView`).
 */
export function PostedExpressionList(props: Readonly<{
  expressions: readonly PostedExpression[];
  accountLifetime: ServerAccountScopeLifetime | null | undefined;
  style?: StyleProp<ViewStyle>;
}>) {
  const styles = stylesheet;
  const { theme } = useUnistyles();
  const packRefs = React.useMemo(
    () =>
      props.expressions.flatMap(({ expression }) =>
        expression.kind === 'pack_asset' ? [expression] : [],
      ),
    [props.expressions],
  );
  const uris = useExactPackAssetUris(packRefs, props.accountLifetime);
  const stickerSize = React.useMemo(
    () => ({
      width: theme.space.s48 + theme.space.s24,
      height: theme.space.s48 + theme.space.s24,
    }),
    [theme.space.s24, theme.space.s48],
  );

  return (
    <View style={[styles.row, props.style]}>
      {props.expressions.map(({ key, testID, expression, expressionItemType }) => {
        if (expression.kind === 'linked_gif') {
          return (
            <View key={key} style={styles.gif}>
              <LinkedGifView testID={testID} expression={expression} accountLifetime={props.accountLifetime ?? null} />
            </View>
          );
        }
        const uri = uris.get(packAssetKey(expression));
        if (expressionItemType === 'emoji') {
          return <PackEmojiGlyph key={key} testID={testID} expression={expression} assetUri={uri} />;
        }
        const listing = resolvePublicPackAssetStoreReference(expression, props.accountLifetime?.scope.serverId);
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
        if (!listing) return <React.Fragment key={key}>{content}</React.Fragment>;
        return (
          <PublicPackAssetLink key={key} testID={testID} label={expression.label} listing={listing} accountLifetime={props.accountLifetime}>
            {content}
          </PublicPackAssetLink>
        );
      })}
    </View>
  );
}

/** A public pack's sticker: a press names its pack and offers Get pack beside it. */
function PublicPackAssetLink(props: Readonly<{
  testID: string;
  label: string;
  listing: PublicPackListing;
  accountLifetime: ServerAccountScopeLifetime | null | undefined;
  children: React.ReactNode;
}>) {
  const anchorRef = React.useRef<View>(null);
  const [open, setOpen] = React.useState(false);
  const close = React.useCallback(() => setOpen(false), []);
  return (
    <View ref={anchorRef} collapsable={false}>
      <HappierPressable
        testID={props.testID}
        accessibilityRole="button"
        accessibilityLabel={props.label}
        hasPopup="dialog"
        expanded={open}
        onPress={() => setOpen(true)}
      >
        {props.children}
      </HappierPressable>
      {open ? (
        <PackListingCallout testID={`${props.testID}:pack`} listing={props.listing} anchorRef={anchorRef} onClose={close} accountLifetime={props.accountLifetime} />
      ) : null}
    </View>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: theme.space.s8,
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
