import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { LinkedGifExpressionRefV1 } from '@happier-dev/protocol/expressions/expressionRefV1';

import {
  resolveLinkedGif,
  type LinkedGifResolution,
  type PluginMediaSourceHostContext,
} from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import { Icon } from '@/components/ui/icons/Icon';
import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { Text } from '@/components/ui/text/Text';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';

import { useExpressionMediaSourceContext } from './useExpressionMediaSources';

export type LinkedGifViewProps = Readonly<{
  expression: LinkedGifExpressionRefV1;
  testID?: string;
}>;

export type LinkedGifContentProps = LinkedGifViewProps &
  Readonly<{
    /** The mounted host's media-source dispatch context; the owner decides availability and fetches. */
    context: PluginMediaSourceHostContext;
    askBeforeLoadingExternalGifs: boolean;
    /** Revalidates when the projected media sources change (a source appears or is withdrawn). */
    mediaSourcesRevision?: unknown;
  }>;

type GifState =
  | Readonly<{ kind: 'resolving'; label: string }>
  | LinkedGifResolution;

/**
 * A posted linked GIF. Resolution belongs to `resolveLinkedGif`: with no admitted source it reads
 * "GIF unavailable" and fetches nothing; behind "Ask before loading external GIFs" it waits for a tap.
 */
export function LinkedGifView(props: LinkedGifViewProps): React.ReactElement {
  const { context, mediaSourcesRevision } = useExpressionMediaSourceContext();
  const askBeforeLoadingExternalGifs =
    useSetting('askBeforeLoadingExternalGifs');
  return (
    <LinkedGifContent
      {...props}
      context={context}
      askBeforeLoadingExternalGifs={askBeforeLoadingExternalGifs}
      mediaSourcesRevision={mediaSourcesRevision}
    />
  );
}

export function LinkedGifContent(
  props: LinkedGifContentProps,
): React.ReactElement {
  const { theme } = useUnistyles();
  const {
    context,
    expression,
    askBeforeLoadingExternalGifs,
    mediaSourcesRevision,
  } = props;
  const [consent, setConsent] = React.useState(false);
  // An answer belongs to the exact admission and consent it was decided under. A linked image is shown only while
  // those inputs are unchanged, so a withdrawn source or re-asked consent drops the URL at once; a label state stays
  // up while the owner re-decides, so an unchanged "unavailable" does not flicker.
  const inputs = React.useMemo(
    () => ({ context, expression, askBeforeLoadingExternalGifs, consent, mediaSourcesRevision }),
    [askBeforeLoadingExternalGifs, consent, context, expression, mediaSourcesRevision],
  );
  const [settled, setSettled] = React.useState<Readonly<{
    inputs: typeof inputs;
    resolution: LinkedGifResolution;
  }> | null>(null);
  React.useEffect(() => {
    const controller = new AbortController();
    const settle = (resolution: LinkedGifResolution) => {
      if (!controller.signal.aborted) setSettled({ inputs, resolution });
    };
    void resolveLinkedGif(
      inputs.context,
      inputs.expression,
      {
        askBeforeLoadingExternalGifs: inputs.askBeforeLoadingExternalGifs,
        consent: inputs.consent,
      },
      controller.signal,
    ).then(settle, () =>
      settle({ kind: 'unavailable', label: inputs.expression.label }),
    );
    return () => controller.abort();
  }, [inputs]);
  const state: GifState =
    settled &&
    (settled.inputs === inputs || settled.resolution.kind !== 'linked')
      ? settled.resolution
      : { kind: 'resolving', label: expression.label };
  // A link that resolved but whose image will not load reads as its label, unavailable.
  const onImageError = React.useCallback(() => {
    setSettled((current) =>
      current?.inputs === inputs && current.resolution.kind === 'linked'
        ? {
            inputs,
            resolution: { kind: 'unavailable', label: current.resolution.label },
          }
        : current,
    );
  }, [inputs]);

  // The frame keeps one size through every state, so a GIF that loads does not move the thread.
  const frameWidth = theme.space.s48 * 5;
  const frameSize = React.useMemo(
    () => ({ width: frameWidth, height: (frameWidth * 3) / 4 }),
    [frameWidth],
  );
  const testID = props.testID ?? 'linked-gif';

  if (state.kind === 'linked') {
    return (
      <View testID={testID} style={styles.root}>
        <View style={[styles.frame, frameSize]}>
          <MediaPicture
            kind="image"
            uri={state.url}
            size={frameSize}
            fit="cover"
            accessibilityLabel={state.label}
            onError={onImageError}
          />
        </View>
        <Text variant="micro" style={styles.attribution} numberOfLines={1}>
          {t('agentInput.expressions.poweredBy', { name: state.attribution })}
        </Text>
      </View>
    );
  }

  const placeholder = (
    <View style={[styles.frame, styles.placeholder, frameSize]}>
      <Icon
        name="gif"
        size={theme.space.s24}
        color={theme.colors.text.tertiary}
      />
      <Text
        variant="meta"
        emphasis="medium"
        numberOfLines={2}
        style={styles.label}
      >
        {state.label}
      </Text>
      {state.kind === 'unavailable' ? (
        <Text variant="micro" style={styles.note}>
          {t('agentInput.expressions.gifUnavailable')}
        </Text>
      ) : state.kind === 'consent_required' ? (
        <Text variant="micro" style={styles.note}>
          {t('agentInput.expressions.tapToLoad')}
        </Text>
      ) : null}
    </View>
  );

  if (state.kind === 'consent_required') {
    return (
      <HappierPressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`${state.label}, ${t('agentInput.expressions.tapToLoad')}`}
        onPress={() => setConsent(true)}
        style={styles.root}
      >
        {placeholder}
      </HappierPressable>
    );
  }
  return (
    <View
      testID={testID}
      style={styles.root}
      accessibilityLabel={
        state.kind === 'unavailable'
          ? `${state.label}, ${t('agentInput.expressions.gifUnavailable')}`
          : state.label
      }
    >
      {placeholder}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { alignSelf: 'flex-start', gap: theme.space.s4 },
  frame: {
    borderRadius: theme.borderRadius.lg,
    overflow: 'hidden',
    backgroundColor: theme.colors.surface.inset,
  },
  placeholder: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space.s4,
    paddingHorizontal: theme.space.s16,
  },
  label: { color: theme.colors.text.secondary, textAlign: 'center' },
  note: { color: theme.colors.text.tertiary, textAlign: 'center' },
  attribution: { color: theme.colors.text.tertiary },
}));
