import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { UsageActionPorts } from '@happier-dev/protocol/actions/executor/usageActions';
import type { UsageRecapComposed } from '@happier-dev/protocol/usage/usageRecap';
import { Modal, type CustomModalConfig, type CustomModalInjectedProps } from '@/modal';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { t } from '@/text';
import { captureUsageViewPng } from '../../usageImageFile';
import { UsageStatCard } from './UsageStatCard';
import { buildUsageStatCardModel } from './usageStatCardModel';

type RenderRecap = NonNullable<UsageActionPorts['renderRecap']>;
type RenderResult = Awaited<ReturnType<RenderRecap>>;

/** A client-only mounted renderer, never an upload, clipboard or share operation. */
export const renderUsageRecapImage = (compose: Parameters<RenderRecap>[0], context: Parameters<RenderRecap>[1],
  commandBridge?: CustomModalConfig['commandBridge']): ReturnType<RenderRecap> => {
  if (context.signal?.aborted) return Promise.resolve({ kind: 'unavailable', reason: 'render_target_unavailable' });
  return new Promise(resolve => {
    let modalId = '';
    let settled = false;
    const finish = (result: RenderResult) => {
      if (settled) return;
      settled = true;
      context.signal?.removeEventListener('abort', cancel);
      if (modalId) Modal.hide(modalId);
      resolve(result);
    };
    const cancel = () => finish({ kind: 'unavailable', reason: 'render_target_unavailable' });
    context.signal?.addEventListener('abort', cancel, { once: true });
    modalId = Modal.show({
      component: UsageRecapImageStage,
      commandBridge,
      props: { compose, signal: context.signal, finish },
      onRequestClose: cancel,
      onHostUnmount: cancel,
      chrome: { kind: 'card', material: 'solid', title: t('usage.board.recap.composing'),
        phonePresentation: 'sheet', dimensions: { size: 'md' }, testID: 'usage-recap-image.modal' },
    });
    if (!modalId) cancel();
    else if (settled) Modal.hide(modalId);
  });
};

function UsageRecapImageStage(props: Readonly<{
  compose: UsageRecapComposed;
  signal?: AbortSignal;
  finish: (result: RenderResult) => void;
}> & CustomModalInjectedProps): React.ReactElement {
  const { theme } = useUnistyles();
  const card = React.useRef<View>(null);
  const capturing = React.useRef(false);
  const laidOut = React.useRef(false);
  const planetReady = React.useRef(false);
  const model = React.useMemo(() => buildUsageStatCardModel(props.compose), [props.compose]);
  React.useEffect(() => () => props.finish({ kind: 'unavailable', reason: 'render_target_unavailable' }), [props.finish]);
  const capture = React.useCallback(() => {
    if (capturing.current || !card.current || !laidOut.current || (Platform.OS !== 'web' && !planetReady.current)) return;
    capturing.current = true;
    void captureUsageViewPng(card.current, { signal: props.signal }).then(
      base64 => props.finish({ kind: 'rendered', base64 }),
      () => props.finish({ kind: 'unavailable', reason: 'render_failed' }),
    );
  }, [props.signal, props.finish]);
  const onLayout = React.useCallback(() => {
    laidOut.current = true;
    capture();
  }, [capture]);
  const planetCapture = React.useMemo(() => ({
    onReady() { planetReady.current = true; capture(); },
    onError() { props.finish({ kind: 'unavailable', reason: 'render_failed' }); },
  }), [capture, props.finish]);
  // The export draws at its own size, wider than a phone, so it is mounted inside a holder that clips all of it and the
  // sheet shows only progress (GO 344 RI D10). Capture reads the card's own box; an ancestor's clip never reaches it.
  return <View style={styles.progress}>
    <ActivitySpinner />
    <View style={styles.holder} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View onLayout={onLayout} style={styles.stage} testID="usage-recap-image.stage">
        <UsageStatCard ref={card} model={model} tone={theme.dark ? 'dark' : 'light'}
          planetCapture={Platform.OS === 'web' ? undefined : planetCapture} testID="usage-recap-image.card" />
      </View>
    </View>
  </View>;
}

const styles = StyleSheet.create(theme => ({
  progress: { alignItems: 'center', justifyContent: 'center', padding: theme.space.s24 },
  holder: { position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'hidden' },
  stage: { position: 'absolute', left: 0, top: 0 },
}));
