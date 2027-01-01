import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { COMMUNITY_INDEX_PRESENT_USER_REPORT_KINDS_V1 } from '@happier-dev/protocol/registries';
import { Checkbox } from '@happier-dev/plugin-ui/components';
import {
  HappierField,
  HappierRadioChoiceList,
  HappierTextField,
} from '@happier-dev/plugin-ui/presentation';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import {
  reportCommunityListing,
  type CommunityIndexPublisherFailure,
  type CommunityIndexReportTarget,
} from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { t } from '@/text';

import { storePublishFailureMessage } from '../publish/storePublication';

type ReportKind = (typeof COMMUNITY_INDEX_PRESENT_USER_REPORT_KINDS_V1)[number];

export type StoreReportSheetProps = CustomModalInjectedProps &
  Readonly<{
    /** The exact Store Index selected by the listing. */
    target: CommunityIndexReportTarget;
    slug: string;
    name: string;
  }>;

type Phase =
  | Readonly<{ kind: 'draft'; failure: CommunityIndexPublisherFailure | null }>
  | Readonly<{ kind: 'sending' }>
  | Readonly<{ kind: 'sent' }>;

/**
 * Report a Community listing to its Store's moderators: one reason, what's wrong, and for copyright the good-faith
 * statement a notice needs. The reporter's identity is not shown to the creator; the Home's report routes own the rest.
 */
export function StoreReportSheet(
  props: StoreReportSheetProps,
): React.ReactElement {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const [kind, setKind] = React.useState<ReportKind | null>(null);
  const [details, setDetails] = React.useState('');
  const [consent, setConsent] = React.useState(false);
  const [phase, setPhase] = React.useState<Phase>({ kind: 'draft', failure: null });
  const { setChrome, onClose, target, slug, name } = props;
  const copyright = kind === 'copyright_dmca';
  const canSend =
    phase.kind === 'draft' &&
    kind !== null &&
    details.trim().length > 0 &&
    (!copyright || consent);

  const send = React.useCallback(async () => {
    if (!canSend || kind === null) return;
    setPhase({ kind: 'sending' });
    const result = await reportCommunityListing(target, slug, {
      kind,
      details: details.trim(),
    });
    setPhase(result.ok ? { kind: 'sent' } : { kind: 'draft', failure: result });
  }, [canSend, details, kind, slug, target]);

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: phase.kind === 'sent' ? 'sent' : 'draft',
      title:
        phase.kind === 'sent'
          ? t('capabilities.store.community.report.sent')
          : t('capabilities.store.community.report.title', { name }),
      subtitle: t('capabilities.store.community.report.subtitle'),
      footer: (
        <CorePluginUiPresentationScope inherit>
          {phase.kind === 'sent' ? (
            <ModalCardFooterActions>
              <RoundButton
                title={t('common.done')}
                testID="store.report.done"
                onPress={onClose}
              />
            </ModalCardFooterActions>
          ) : (
            <ModalCardFooterActions
              cancel={{ onPress: onClose, testID: 'store.report.cancel' }}
            >
              <RoundButton
                title={t('capabilities.store.community.report.send')}
                testID="store.report.send"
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
  }, [canSend, name, onClose, phase, send, setChrome]);

  if (phase.kind === 'sent') return <View testID="store.report.sent" />;
  const disabled = phase.kind === 'sending';
  const options = COMMUNITY_INDEX_PRESENT_USER_REPORT_KINDS_V1.map((id) => ({
    id,
    title: t(`capabilities.store.community.report.kinds.${id}.title`),
    description: t(
      `capabilities.store.community.report.kinds.${id}.description`,
    ),
  }));
  return (
    <CorePluginUiPresentationScope>
      <View style={[styles.body, { paddingHorizontal: gutter }]}>
        <HappierRadioChoiceList<ReportKind>
          presentation="rows"
          theme={pluginTheme}
          options={options}
          accessibilityLabel={t('capabilities.store.community.report.entry')}
          value={kind}
          disabled={disabled}
          onChange={setKind}
          testIDPrefix="store.report.kind"
        />
        <HappierField
          label={t('capabilities.store.community.report.detailsLabel')}
          hint={t('capabilities.store.community.report.detailsHint')}
          theme={pluginTheme}
        >
          <HappierTextField
            label={t('capabilities.store.community.report.detailsLabel')}
            value={details}
            multiline
            required
            disabled={disabled}
            onChangeText={setDetails}
            theme={pluginTheme}
            testID="store.report.details"
          />
        </HappierField>
        {copyright ? (
          <Checkbox
            testID="store.report.consent"
            checked={consent}
            disabled={disabled}
            label={t('capabilities.store.community.report.copyrightConsent')}
            onChange={setConsent}
          />
        ) : null}
        {phase.kind === 'draft' && phase.failure ? (
          <SurfaceStateCard
            kind="error"
            size="line"
            testID="store.report.failure"
            title={phase.failure.code === 'failed'
              ? t('capabilities.store.community.report.failed')
              : storePublishFailureMessage(phase.failure, 'listing')}
          />
        ) : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
}));
