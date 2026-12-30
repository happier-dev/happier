import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierDisclosureToggle } from '@happier-dev/plugin-ui/presentation';
import type { RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

import { ArtifactReadOnlyPreview } from '@/components/artifacts/ArtifactReadOnlyPreview';
import {
  DisclosedCodeText,
  useCoreDisclosureToggleBinding,
} from '@/components/ui/lists/DisclosureCaret';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { StoreAssetPackGallery } from '../StoreAssetPackGallery';
import {
  isStoreExactDocumentPayload,
  openStorePayloadPreview,
  type StorePayloadPreview as Preview,
} from './storePayloadPreview';

type Opened =
  | Readonly<{ state: 'opening' }>
  | Readonly<{ state: 'ready'; preview: Preview }>
  | Readonly<{ state: 'unreadable' }>;

/**
 * The frozen public copy itself, in the shared read-only viewer: what Publish shows before it leaves and what a
 * listing shows after. `exact` adds the disclosure with the exact public text (prompts, parameters and literals).
 */
export function StorePayloadPreview(
  props: Readonly<{
    payload: Parameters<typeof openStorePayloadPreview>[0] | RegistryAssetPackPayloadV1;
    title: string;
    exact?: boolean;
    /** The copy already is public (a listing), rather than about to be (Publish). */
    published?: boolean;
    /** What the exact contents are called where they do not become public (a catalog file). */
    exactLabel?: string;
    /** Publish's catalogue preview has its own cover; the visual payload opens with the exact contents. */
    collapseVisual?: boolean;
    /** Inside a sheet's aside the viewer gets a fixed frame; on a page it takes its natural height. */
    bounded?: boolean;
  }>,
) {
  const { payload, title } = props;
  if (payload.kind === 'asset') return <StoreAssetPackGallery pack={payload} />;
  return (
    <ArtifactPayloadPreview
      payload={payload}
      title={title}
      exact={props.exact === true}
      exactLabel={props.exactLabel ?? t(props.published
        ? 'capabilities.store.community.listing.publicContent' : 'capabilities.store.community.listing.exactContent')}
      bounded={props.bounded === true}
      collapseVisual={props.collapseVisual === true}
    />
  );
}

function ArtifactPayloadPreview({
  payload,
  title,
  exact,
  exactLabel,
  bounded,
  collapseVisual,
}: Readonly<{
  payload: Parameters<typeof openStorePayloadPreview>[0];
  title: string;
  exact: boolean;
  exactLabel: string;
  bounded: boolean;
  collapseVisual: boolean;
}>) {
  const [opened, setOpened] = React.useState<Opened>({ state: 'opening' });
  React.useEffect(() => {
    let current = true;
    setOpened({ state: 'opening' });
    openStorePayloadPreview(payload, title).then(
      (preview) => {
        if (current)
          setOpened(
            preview ? { state: 'ready', preview } : { state: 'unreadable' },
          );
      },
      () => {
        if (current) setOpened({ state: 'unreadable' });
      },
    );
    return () => {
      current = false;
    };
  }, [payload, title]);

  const unavailable = (
    <View style={styles.fallback}>
      <Text variant="meta" style={styles.quiet}>
        {t('capabilities.store.community.listing.previewUnavailable')}
      </Text>
    </View>
  );
  const preview = opened.state === 'ready' ? opened.preview : null;
  if (isStoreExactDocumentPayload(payload)) return preview && exact ? <ExactContent label={exactLabel} text={preview.exactText} /> : null;
  const frame = (
    <View style={styles.root} testID="store.payload.preview">
      <View
        style={[styles.frame, bounded ? styles.bounded : null]}
        aria-busy={opened.state === 'opening'}
      >
        {preview?.artifact ? (
          <ArtifactReadOnlyPreview
            artifact={preview.artifact}
            binaryBytes={preview.binaryBytes}
            textStyle={styles.fallback}
          >
            {unavailable}
          </ArtifactReadOnlyPreview>
        ) : opened.state === 'opening' ? null : (
          unavailable
        )}
      </View>
    </View>
  );
  if (collapseVisual) {
    return <ExactContentDisclosure label={exactLabel}>
      {frame}
      {exact && preview ? <ExactContentText text={preview.exactText} /> : null}
    </ExactContentDisclosure>;
  }
  return (
    <View style={styles.root}>
      {frame}
      {exact && preview ? <ExactContent label={exactLabel} text={preview.exactText} /> : null}
    </View>
  );
}

function ExactContent(props: Readonly<{ text: string; label: string }>) {
  return <ExactContentDisclosure label={props.label}><ExactContentText text={props.text} /></ExactContentDisclosure>;
}

function ExactContentText(props: Readonly<{ text: string }>) {
  return (
    <ScrollView style={styles.exactBody} nestedScrollEnabled>
      <DisclosedCodeText testID="store.payload.exact.text">{props.text}</DisclosedCodeText>
    </ScrollView>
  );
}

function ExactContentDisclosure(props: Readonly<{ children: React.ReactNode; label: string }>) {
  const disclosure = useCoreDisclosureToggleBinding();
  const [open, setOpen] = React.useState(false);
  return (
    <View style={styles.exact}>
      <HappierDisclosureToggle
        testID="store.payload.exact"
        label={props.label}
        open={open}
        onPress={() => setOpen((value) => !value)}
        caret={disclosure.renderCaret(open)}
        renderLabel={disclosure.renderLabel}
        focusColor={disclosure.focusColor}
      />
      {open ? props.children : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.s8 },
  frame: {
    overflow: 'hidden',
    borderRadius: theme.borderRadius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.base,
  },
  bounded: { height: 280 },
  fallback: { padding: theme.space.s16 },
  exact: { gap: theme.space.s6 },
  exactBody: {
    maxHeight: 240,
    padding: theme.space.s12,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface.inset,
  },
  quiet: { color: theme.colors.text.secondary },
}));
