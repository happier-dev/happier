import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField, HappierRadioChoiceList, HappierTextField } from '@happier-dev/plugin-ui/presentation';
import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';

import { BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ConnectedAccountGuideLink } from '@/components/settings/connectedServices/account/ConnectedAccountGuide';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import { connectHomeComputeProvider, replaceHomeComputeProviderKey } from '@/sync/ops/home/homeComputeOperations';
import { t } from '@/text';

import { homeComputeProviderName } from './homeComputePresentation';
import { useHomeCompute, useHomeComputeWrite } from './useHomeCompute';

type Service = HomeComputeReadV1['choices'][number]['service'];
type SheetProps = Readonly<{ context: HomeAdministrationContext }> & (
  | Readonly<{ kind: 'connect' }>
  | Readonly<{ kind: 'replace'; providerId: string }>
);

/** What the provider's own sign-in form asks for: its key, where to make one, and what it needs beside it (a team, a project). */
function readKeyForm(service: Service) {
  const declaration = BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS[`${service.pluginId}/${service.localId}`];
  const mode = declaration?.descriptor.authentication.modes.find((candidate) => candidate.kind === 'manual');
  const text = (value: unknown) => resolvePluginLocalizedText({ projection: null, pluginId: service.pluginId, value });
  return {
    keyLabel: mode?.fields[0] ? text(mode.fields[0].title) : t('homeGovernance.compute.key'),
    keyShape: mode?.setup?.shapeHint ? text(mode.setup.shapeHint) : undefined,
    consoleUrl: mode?.setup?.url,
    fields: (mode?.configuration?.fields ?? []).map((field) => ({ id: field.id, label: text(field.title), required: field.required === true })),
  };
}

/** Connecting a provider, or giving a connected one a new key (lab cloud-machines-r2 a6). The Home asks the provider before it stores a key. */
export function HomeComputeKeySheet(props: SheetProps & CustomModalInjectedProps) {
  const { context, onClose, setChrome } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const phoneSheet = useIsBottomSheet();
  const compute = useHomeCompute(context.scope.serverId);
  const write = useHomeComputeWrite(compute, context);
  const read = compute.snapshot?.data ?? null;
  const replaced = props.kind === 'replace' ? read?.providers.find(({ entry }) => entry.id === props.providerId) : undefined;
  const choices = read?.choices ?? [];
  const [chosen, setChosen] = React.useState<string | null>(() => choices.length === 1 ? choiceId(choices[0]!) : null);
  const choice = choices.find((candidate) => choiceId(candidate) === chosen) ?? null;
  const service = props.kind === 'replace' ? replaced?.service : choice?.service;
  const form = React.useMemo(() => service ? readKeyForm(service) : null, [service]);
  const [key, setKey] = React.useState('');
  const [configuration, setConfiguration] = React.useState<Readonly<Record<string, string>>>({});
  const [isSaving, setIsSaving] = React.useState(false);
  const [refusal, setRefusal] = React.useState<Readonly<{ isAboutKey: boolean; body: string }> | null>(null);
  const isReady = form !== null && key.trim() !== '' && form.fields.every((field) => !field.required || configuration[field.id]?.trim());
  const name = props.kind === 'replace' ? (read ? homeComputeProviderName(read, props.providerId) : '') : choice?.name ?? '';

  const edit = () => setRefusal(null);
  const submit = React.useCallback(async () => {
    if (!isReady || isSaving) return;
    setIsSaving(true);
    setRefusal(null);
    const settings = Object.fromEntries((form?.fields ?? []).flatMap(({ id }) => configuration[id]?.trim() ? [[id, configuration[id].trim()]] : []));
    const credential = { key: key.trim(), ...(Object.keys(settings).length > 0 ? { configuration: settings } : {}) };
    const result = await write(({ revision }) => props.kind === 'replace'
      ? replaceHomeComputeProviderKey({ scope: context.scope, expectedRevision: revision, providerId: props.providerId, ...credential })
      : connectHomeComputeProvider({ scope: context.scope, expectedRevision: revision, provider: choice!.provider, ...credential }));
    setIsSaving(false);
    if (result.kind !== 'failed') return onClose();
    const { code } = result.failure;
    setRefusal({ isAboutKey: code === 'home_compute_key_refused' || code === 'home_compute_key_other_account',
      body: homeGovernanceFailureNotice(result.failure).body });
  }, [choice, configuration, context.scope, form, isReady, isSaving, key, onClose, props, write]);

  const title = props.kind === 'replace' ? t('homeGovernance.compute.replaceTitle', { name }) : t('homeGovernance.compute.which');
  const subtitle = props.kind === 'replace' ? t('homeGovernance.compute.replaceBody')
    : t(read?.plansDecide ? 'homeGovernance.compute.whichPlans'
      : read?.access.who === 'nobody' ? 'homeGovernance.compute.whichNobody' : 'homeGovernance.compute.whichEveryone');
  const primary = props.kind === 'replace' ? t('homeGovernance.compute.replaceKey')
    : choice ? t('homeGovernance.compute.connect', { name }) : t('homeGovernance.compute.addProvider');
  const note = React.useMemo(() => <Text variant="meta" style={styles.secondary}>{t('homeGovernance.compute.keyNote')}</Text>, []);
  React.useEffect(() => {
    setChrome?.({
      kind: 'card', header: 'question', title, subtitle, testID: 'home-compute-key-sheet', scrollHost: 'bounded', phonePresentation: 'sheet',
      dimensions: { size: 'md' },
      footer: (
        <ModalCardFooterActions {...(phoneSheet ? {} : { lead: note })}>
          <RoundButton size="small" display="inverted" title={t('common.cancel')} testID="home-compute-key-cancel" disabled={isSaving} onPress={onClose} />
          <RoundButton size="small" title={primary} testID="home-compute-key-save" disabled={!isReady} loading={isSaving} onPress={() => { void submit(); }} />
        </ModalCardFooterActions>
      ),
    });
  }, [isReady, isSaving, note, onClose, phoneSheet, primary, setChrome, submit, subtitle, title]);

  const fields = form ? (
    <View style={styles.fields}>
      <HappierField label={form.keyLabel} theme={pluginTheme} hint={form.keyShape} issue={refusal?.isAboutKey ? refusal.body : undefined}
        labelAction={form.consoleUrl ? <ConnectedAccountGuideLink guide={{ consoleUrl: form.consoleUrl, service: replaced?.name ?? choice?.name }} /> : undefined}>
        <HappierTextField label={form.keyLabel} secure value={key} disabled={isSaving} theme={pluginTheme} testID="home-compute-key-input"
          onChangeText={(text) => { setKey(text); edit(); }} />
      </HappierField>
      {form.fields.map((field) => (
        <HappierField key={field.id} label={field.label} theme={pluginTheme}>
          <HappierTextField label={field.label} value={configuration[field.id] ?? ''} disabled={isSaving} theme={pluginTheme} autoCapitalize="none"
            testID={`home-compute-key-${field.id}`} onChangeText={(text) => { setConfiguration((current) => ({ ...current, [field.id]: text })); edit(); }} />
        </HappierField>
      ))}
    </View>
  ) : null;
  return (
    <CorePluginUiPresentationScope>
      <View style={[styles.body, { paddingHorizontal: gutter }]}>
        {props.kind === 'replace' ? fields : (
          <HappierRadioChoiceList<string>
            presentation="rows"
            theme={pluginTheme}
            accessibilityLabel={title}
            testIDPrefix="home-compute-choice"
            value={chosen}
            disabled={isSaving}
            onChange={(id) => { setChosen(id); setKey(''); setConfiguration({}); edit(); }}
            options={choices.map((candidate) => ({
              id: choiceId(candidate),
              title: candidate.name,
              leading: <ConnectedServiceMark legacyServiceId={null} service={candidate.service} size="row" />,
              ...(choiceId(candidate) === chosen ? { detail: fields } : {}),
            }))}
          />
        )}
        {refusal && !refusal.isAboutKey ? (
          <Text variant="body" style={styles.error} accessibilityRole="alert" testID="home-compute-key-refusal">{refusal.body}</Text>
        ) : null}
        {phoneSheet ? note : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

const choiceId = ({ provider }: HomeComputeReadV1['choices'][number]) => `${provider.pluginId}/${provider.localId}`;

export function showHomeComputeKeySheet(params: SheetProps): void {
  Modal.show({
    component: HomeComputeKeySheet,
    webPlacement: 'top',
    chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', dimensions: { size: 'md' } },
    props: params,
  });
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
  fields: { gap: theme.space.s16 },
  secondary: { color: theme.colors.text.secondary },
  error: { color: theme.colors.state.danger.textForeground },
}));
