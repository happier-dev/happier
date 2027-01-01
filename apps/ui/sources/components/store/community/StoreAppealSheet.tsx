import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierTextField,
} from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import {
  appealCommunityListing,
  type CommunityIndexPublisherFailure,
  type StorePublishDestination,
} from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { t } from '@/text';

import { storePublishFailureMessage } from '../publish/storePublication';

export type StoreAppealSheetProps = CustomModalInjectedProps &
  Readonly<{
    destination: StorePublishDestination;
    slug: string;
    onSent: () => void;
  }>;

type Phase =
  | Readonly<{ kind: 'draft'; failure: CommunityIndexPublisherFailure | null }>
  | Readonly<{ kind: 'sending' }>
  | Readonly<{ kind: 'sent' }>;

/**
 * A publisher's appeal or counter-notice on a restricted listing (Plan B FB5): one statement for the operator, sent
 * to the listing's appeal route. The operator's review and the claimant's reply happen on the Home.
 */
export function StoreAppealSheet(
  props: StoreAppealSheetProps,
): React.ReactElement {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const [details, setDetails] = React.useState('');
  const [phase, setPhase] = React.useState<Phase>({
    kind: 'draft',
    failure: null,
  });
  const { setChrome, onClose, destination, slug, onSent } = props;
  const canSend = phase.kind === 'draft' && details.trim().length > 0;

  const send = React.useCallback(async () => {
    if (!canSend) return;
    setPhase({ kind: 'sending' });
    const result = await appealCommunityListing(destination, slug, details.trim());
    setPhase(result.ok ? { kind: 'sent' } : { kind: 'draft', failure: result });
    if (result.ok) onSent();
  }, [canSend, destination, details, slug, onSent]);

  const sent = phase.kind === 'sent';
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: sent ? 'sent' : 'draft',
      title: sent
        ? t('capabilities.store.community.mine.appealSent')
        : t('capabilities.store.community.mine.appealTitle'),
      subtitle: sent
        ? undefined
        : t('capabilities.store.community.mine.appealHint'),
      footer: (
        <CorePluginUiPresentationScope inherit>
          {sent ? (
            <ModalCardFooterActions>
              <RoundButton
                title={t('common.done')}
                testID="store.appeal.done"
                onPress={onClose}
              />
            </ModalCardFooterActions>
          ) : (
            <ModalCardFooterActions
              cancel={{ onPress: onClose, testID: 'store.appeal.cancel' }}
            >
              <RoundButton
                title={t('capabilities.store.community.mine.appealSend')}
                testID="store.appeal.send"
                disabled={!canSend}
                loading={phase.kind === 'sending'}
                onPress={() => {
                  void send();
                }}
              />
            </ModalCardFooterActions>
          )}
        </CorePluginUiPresentationScope>
      ),
    });
  }, [canSend, onClose, phase.kind, send, sent, setChrome]);

  if (sent) return <View testID="store.appeal.sent" />;
  return (
    <CorePluginUiPresentationScope>
      <View style={[styles.body, { paddingHorizontal: gutter }]}>
        <HappierField
          label={t('capabilities.store.community.mine.appealLabel')}
          theme={pluginTheme}
        >
          <HappierTextField
            label={t('capabilities.store.community.mine.appealLabel')}
            value={details}
            multiline
            required
            disabled={phase.kind === 'sending'}
            onChangeText={setDetails}
            theme={pluginTheme}
            testID="store.appeal.details"
          />
        </HappierField>
        {phase.kind === 'draft' && phase.failure ? (
          <SurfaceStateCard
            kind="error"
            size="line"
            testID="store.appeal.failure"
            title={storePublishFailureMessage(phase.failure, 'listing')}
          />
        ) : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

/** Opens the appeal as the question-headed card over My listings (a bottom sheet on a phone). */
export function showStoreAppealSheet(
  props: Omit<StoreAppealSheetProps, 'onClose' | 'setChrome'>,
): void {
  Modal.show({
    component: StoreAppealSheet,
    props,
    chrome: {
      kind: 'card',
      header: 'question',
      title: t('capabilities.store.community.mine.appealTitle'),
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      dimensions: { size: 'md' },
      testID: 'store.appeal.modal',
    },
  });
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
}));
