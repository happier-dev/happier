import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField, HappierRadioChoiceList, HappierTextField } from '@happier-dev/plugin-ui/presentation';

import { BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { ConnectedAccountGuideLink } from '@/components/settings/connectedServices/account/ConnectedAccountGuide';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { t } from '@/text';

import type { ComputeChangeResult, ComputeKeySheetTarget, ComputeOwner } from './computeOwner';
import { computeProviderName, formatComputeUsd, type ComputeRead } from './computePresentation';

type Service = ComputeRead['choices'][number]['service'];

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

/** The flow of a new provider whose owner says who may use it: its key, then who. */
const CONNECT_STEPS = ['key', 'who'] as const;

/**
 * Connecting a provider, or giving a connected one a new key (lab cloud-machines-r2 a6). The Home asks the provider
 * before it stores a key. With an `audience`, a new provider goes on to who may use it (a7).
 */
export function ComputeKeySheet(props: Readonly<{ owner: ComputeOwner; target: ComputeKeySheetTarget; audience?: React.ReactNode }> & ComputeKeySheetInjectedProps) {
  const { owner, target, onClose, onSettled, setChrome } = props;
  const { testID } = owner;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const phoneSheet = useIsBottomSheet();
  const { read } = owner.state;
  const replaced = target.kind === 'replace' ? read?.providers.find(({ entry }) => entry.id === target.providerId) : undefined;
  const broker = !!(replaced?.entry.broker || read?.brokerRequired);
  const terms = target.kind === 'replace' ? target.review?.terms : undefined;
  const choices = read?.choices ?? [];
  const [chosen, setChosen] = React.useState<string | null>(() => choices.length === 1 ? choiceId(choices[0]!) : null);
  const choice = choices.find((candidate) => choiceId(candidate) === chosen) ?? null;
  const service = target.kind === 'replace' ? replaced?.service : choice?.service;
  const form = React.useMemo(() => service ? readKeyForm(service) : null, [service]);
  const [key, setKey] = React.useState('');
  const [configuration, setConfiguration] = React.useState<Readonly<Record<string, string>>>({});
  const [isSaving, setIsSaving] = React.useState(false);
  const hasSteps = target.kind === 'connect' && props.audience !== undefined;
  const [step, setStep] = React.useState<typeof CONNECT_STEPS[number]>('key');
  const [refusal, setRefusal] = React.useState<Readonly<{ isAboutKey: boolean; body: string }> | null>(null);
  const isReady = form !== null && key.trim() !== '' && form.fields.every((field) => !field.required || configuration[field.id]?.trim());
  const name = target.kind === 'replace' ? (read ? computeProviderName(read, target.providerId) : '') : choice?.name ?? '';

  const edit = () => setRefusal(null);
  const submit = React.useCallback(async () => {
    if (!isReady || isSaving) return;
    setIsSaving(true);
    setRefusal(null);
    const settings = Object.fromEntries((form?.fields ?? []).flatMap(({ id }) => configuration[id]?.trim() ? [[id, configuration[id].trim()]] : []));
    const credential = { key: key.trim(), ...(Object.keys(settings).length > 0 ? { configuration: settings } : {}) };
    const result = await (target.kind === 'replace' ? owner.replaceKey({ providerId: target.providerId, ...credential, ...(target.review ? { review: target.review } : {}) })
      : owner.connect({ provider: choice!.provider, ...credential }));
    setIsSaving(false);
    if (result.kind !== 'failed') {
      onSettled(result);
      return result.kind === 'saved' && hasSteps ? setStep('who') : onClose();
    }
    const { code } = result.failure;
    setRefusal({ isAboutKey: code === 'home_compute_key_refused' || code === 'home_compute_key_other_account',
      body: result.failure.body });
  }, [choice, configuration, form, hasSteps, isReady, isSaving, key, onClose, onSettled, owner, target]);

  const title = terms ? t('homeGovernance.compute.limits') : target.kind === 'replace' ? t('homeGovernance.compute.replaceTitle', { name }) : owner.words().which;
  const subtitle = target.kind === 'replace' ? t(broker ? 'homeGovernance.compute.replaceBrokerBody' : 'homeGovernance.compute.replaceBody')
    : owner.words().whichBody;
  const primary = terms ? t('common.save') : target.kind === 'replace' ? t('homeGovernance.compute.replaceKey')
    : choice ? t('homeGovernance.compute.connect', { name }) : t('homeGovernance.compute.addProvider');
  const note = React.useMemo(() => <Text variant="meta" style={styles.secondary}>
    {t(broker ? 'homeGovernance.compute.brokerStoredKey' : 'homeGovernance.compute.keyNote')}
  </Text>, [broker]);
  React.useEffect(() => {
    const chrome = { ...COMPUTE_KEY_SHEET.chrome, screenKey: step, testID: `${testID}-key-sheet`,
      ...(hasSteps ? { headerTop: <WizardStepDots kind="flow" currentStepIndex={CONNECT_STEPS.indexOf(step)} stepCount={CONNECT_STEPS.length} /> } : {}) };
    if (step === 'who') {
      return setChrome?.({ ...chrome, title: t('homeGovernance.compute.who'), subtitle: t('homeGovernance.compute.whoBody'),
        footer: (
          <ModalCardFooterActions>
            <RoundButton size="small" title={t('common.done')} testID={`${testID}-key-done`} onPress={onClose} />
          </ModalCardFooterActions>
        ) });
    }
    setChrome?.({
      ...chrome, title, subtitle,
      footer: (
        <ModalCardFooterActions {...(phoneSheet ? {} : { lead: note })}>
          <RoundButton size="small" display="inverted" title={t('common.cancel')} testID={`${testID}-key-cancel`} disabled={isSaving} onPress={onClose} />
          <RoundButton size="small" title={primary} testID={`${testID}-key-save`} disabled={!isReady} loading={isSaving} onPress={() => { void submit(); }} />
        </ModalCardFooterActions>
      ),
    });
  }, [hasSteps, isReady, isSaving, note, onClose, phoneSheet, primary, setChrome, step, submit, subtitle, testID, title]);

  if (step === 'who') {
    return (
      <CorePluginUiPresentationScope>
        <ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
          <View style={[styles.body, { paddingHorizontal: gutter }]}><ItemGroup header="none">{props.audience}</ItemGroup></View>
        </ListPresentationProvider>
      </CorePluginUiPresentationScope>
    );
  }

  const fields = form ? (
    <View style={styles.fields}>
      <HappierField label={form.keyLabel} theme={pluginTheme} hint={form.keyShape} issue={refusal?.isAboutKey ? refusal.body : undefined}
        labelAction={form.consoleUrl ? <ConnectedAccountGuideLink guide={{ consoleUrl: form.consoleUrl, service: replaced?.name ?? choice?.name }} /> : undefined}>
        <HappierTextField label={form.keyLabel} secure value={key} disabled={isSaving} theme={pluginTheme} testID={`${testID}-key-input`}
          onChangeText={(text) => { setKey(text); edit(); }} />
      </HappierField>
      {form.fields.map((field) => (
        <HappierField key={field.id} label={field.label} theme={pluginTheme}>
          <HappierTextField label={field.label} value={configuration[field.id] ?? ''} disabled={isSaving} theme={pluginTheme} autoCapitalize="none"
            testID={`${testID}-key-${field.id}`} onChangeText={(text) => { setConfiguration((current) => ({ ...current, [field.id]: text })); edit(); }} />
        </HappierField>
      ))}
    </View>
  ) : null;
  return (
    <CorePluginUiPresentationScope>
      <View style={[styles.body, { paddingHorizontal: gutter }]}>
        {terms ? (
          <View style={styles.fields}>
            <Text variant="body">{t('homeGovernance.compute.atOnce')}: {terms.machinesAtOnce ?? '—'}</Text>
            <Text variant="body">{t('homeGovernance.compute.hourPrice')}: {terms.standardHourUsd === undefined ? '—' : formatComputeUsd(terms.standardHourUsd)}</Text>
            <Text variant="body">{t('homeGovernance.compute.spendLimit')}: {terms.monthlySpendUsd === undefined ? '—' : formatComputeUsd(terms.monthlySpendUsd)}</Text>
            {terms.allowedSizes?.length ? <Text variant="body">{terms.allowedSizes.map(cloudComputerSizeText).join(', ')}</Text> : null}
          </View>
        ) : null}
        {target.kind === 'replace' ? fields : (
          <HappierRadioChoiceList<string>
            presentation="rows"
            theme={pluginTheme}
            accessibilityLabel={title}
            testIDPrefix={`${testID}-choice`}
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
          <Text variant="body" style={styles.error} accessibilityRole="alert" testID={`${testID}-key-refusal`}>{refusal.body}</Text>
        ) : null}
        {phoneSheet ? note : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

const choiceId = ({ provider }: ComputeRead['choices'][number]) => `${provider.pluginId}/${provider.localId}`;

const COMPUTE_KEY_SHEET = {
  webPlacement: 'top',
  chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', dimensions: { size: 'md' } },
} as const;

export type ComputeKeySheetInjectedProps = CustomModalInjectedProps & Readonly<{ onSettled: (result: ComputeChangeResult) => void }>;

type RenderKeySheet = (sheet: ComputeKeySheetInjectedProps) => React.ReactElement;

function KeySheetHost({ render, ...sheet }: Readonly<{ render: RenderKeySheet }> & ComputeKeySheetInjectedProps) {
  return render(sheet);
}

/**
 * How an owner opens the sheet, and what came of it. What is rendered reads the owner itself, so it follows what
 * changes while it is open.
 */
export function showComputeKeySheet(render: RenderKeySheet): Promise<ComputeChangeResult> {
  return new Promise((resolve) => {
    // Closing after a save comes second and changes nothing.
    const onGone = () => resolve({ kind: 'closed' });
    const id = Modal.show({ ...COMPUTE_KEY_SHEET, component: KeySheetHost, props: { render, onSettled: resolve }, onRequestClose: onGone, onHostUnmount: onGone });
    if (!id) onGone();
  });
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
  fields: { gap: theme.space.s16 },
  secondary: { color: theme.colors.text.secondary },
  error: { color: theme.colors.state.danger.textForeground },
}));
