import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField, HappierTextField } from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

function RestrictionReasonSheet({ onClose, setChrome, listing, onAnswer }: CustomModalInjectedProps & Readonly<{
  listing: string;
  onAnswer: (reason: string | null) => void;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const [text, setText] = React.useState('');
  const reason = text.trim();
  const label = t('homeGovernance.person.publicProfileReason');
  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      footer: (
        <ModalCardFooterActions
          cancel={{ onPress: () => { onAnswer(null); onClose(); }, testID: 'home-community-report-restrict-cancel' }}
        >
          <RoundButton display="default"
            title={t('homeGovernance.communityReports.restrictAction')}
            testID="home-community-report-restrict-confirm"
            disabled={!reason}
            onPress={() => { onAnswer(reason); onClose(); }} />
        </ModalCardFooterActions>
      ),
    });
  }, [onAnswer, onClose, reason, setChrome]);
  return (
    <CorePluginUiPresentationScope>
      <View style={[styles.body, { paddingHorizontal: gutter }]}>
        <HappierField label={label} theme={pluginTheme}>
          <HappierTextField label={label} value={text} multiline required onChangeText={setText} theme={pluginTheme}
            testID="home-community-report-restrict-reason" />
        </HappierField>
        {reason ? (
          <HappierField label={t('common.preview')} theme={pluginTheme}>
            {/* The notice the publisher reads in My listings. */}
            <AttentionBanner placement="inline" testID="home-community-report-restrict-preview"
              title={t('capabilities.store.community.mine.restrictedTitle', { name: listing })}
              description={t('capabilities.store.community.mine.restrictedBody', { reason })} />
          </HappierField>
        ) : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

export function requestCommunityRestrictionReason(listing: string): Promise<string | null> {
  return new Promise(resolve => {
    Modal.show({
      component: RestrictionReasonSheet,
      props: { listing, onAnswer: resolve },
      onRequestClose: () => resolve(null),
      onHostUnmount: () => resolve(null),
      chrome: {
        kind: 'card',
        header: 'question',
        title: t('homeGovernance.communityReports.restrictTitle', { listing }),
        subtitle: t('homeGovernance.communityReports.restrictBody'),
        phonePresentation: 'sheet',
        scrollHost: 'bounded',
        bodyScroll: 'auto',
        dimensions: { size: 'md' },
        testID: 'home-community-report-restrict-sheet',
      },
    });
  });
}

const styles = StyleSheet.create(theme => ({
  body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
}));
