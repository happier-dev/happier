import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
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
import { reportCommunityListing } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

const REPORT_KINDS = [
  'abuse',
  'malware',
  'impersonation',
  'copyright_dmca',
] as const;
type ReportKind = (typeof REPORT_KINDS)[number];

export type StoreReportSheetProps = CustomModalInjectedProps &
  Readonly<{
    /** The Home whose Store lists the item. */
    scope: ServerAccountScope;
    slug: string;
    name: string;
  }>;

type Phase = 'draft' | 'sending' | 'failed' | 'sent';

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
  const [phase, setPhase] = React.useState<Phase>('draft');
  const { setChrome, onClose, scope, slug, name } = props;
  const copyright = kind === 'copyright_dmca';
  const canSend =
    kind !== null &&
    details.trim().length > 0 &&
    (!copyright || consent) &&
    phase !== 'sending';

  const send = React.useCallback(async () => {
    if (!canSend || kind === null) return;
    setPhase('sending');
    const result = await reportCommunityListing(scope, slug, {
      kind,
      details: details.trim(),
    });
    setPhase(result.ok ? 'sent' : 'failed');
  }, [canSend, details, kind, scope, slug]);

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: phase === 'sent' ? 'sent' : 'draft',
      title:
        phase === 'sent'
          ? t('capabilities.store.community.report.sent')
          : t('capabilities.store.community.report.title', { name }),
      subtitle: t('capabilities.store.community.report.subtitle'),
      footer: (
        <CorePluginUiPresentationScope inherit>
          {phase === 'sent' ? (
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
                loading={phase === 'sending'}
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

  if (phase === 'sent') return <View testID="store.report.sent" />;
  const disabled = phase === 'sending';
  const options = REPORT_KINDS.map((id) => ({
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
          value={kind ?? undefined}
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
        {phase === 'failed' ? (
          <SurfaceStateCard
            kind="error"
            size="line"
            testID="store.report.failure"
            title={t('capabilities.store.community.report.failed')}
          />
        ) : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
}));
