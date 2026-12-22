import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField, HappierTextField } from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

function RestrictionReasonSheet({ onClose, setChrome, onAnswer }: CustomModalInjectedProps & Readonly<{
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
          note={t('homeGovernance.communityReports.restrictConsequence')}
        >
          <RoundButton display="destructive"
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
          <SurfaceStateCard kind="warning" size="line"
            title={t('common.preview')}
            reason={t('capabilities.store.community.mine.restrictedBody', { reason })}
            testID="home-community-report-restrict-preview" />
        ) : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

export function requestCommunityRestrictionReason(listing: string): Promise<string | null> {
  return new Promise(resolve => {
    Modal.show({
      component: RestrictionReasonSheet,
      props: { onAnswer: resolve },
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
