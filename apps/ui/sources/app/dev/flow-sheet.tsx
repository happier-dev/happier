import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useLocalSearchParams } from 'expo-router';
import {
  HappierField,
  HappierFlowResultLine,
  HappierRadioChoiceList,
  HappierTextField,
} from '@happier-dev/plugin-ui/presentation';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * Specimen of the flow sheet's shared parts (UI SYSTEM, lab coherence-system-r3-1203 r3e/r3f style C): a three-step
 * sheet (Start, Setup, Result) in the real modal frame with the `question` head, the flow step dots and the result
 * line. `?step=setup|result` opens on that step. No sign-in.
 */
export default function FlowSheetScreen() {
  const { step } = useLocalSearchParams<{ step?: string }>();
  const initialStep: Step =
    step === 'setup' || step === 'result' ? step : 'start';
  const open = React.useCallback(() => {
    Modal.show({
      component: FlowSheet,
      webPlacement: 'top',
      chrome: {
        kind: 'card',
        header: 'question',
        phonePresentation: 'sheet',
        scrollHost: 'bounded',
        dimensions: { size: 'md' },
        testID: 'flow-sheet',
      },
      props: { initialStep },
    });
  }, [initialStep]);
  React.useEffect(() => {
    if (isDevRouteEnabled()) open();
  }, [open]);
  if (!isDevRouteEnabled()) return null;
  return (
    <View style={{ padding: 24, alignItems: 'flex-start' }}>
      <RoundButton title="Deploy an app" onPress={open} />
    </View>
  );
}

type Step = 'start' | 'setup' | 'result';
const STEPS: readonly Step[] = ['start', 'setup', 'result'];
type Source = 'storefront' | 'billing' | 'docs';

function FlowSheet(
  props: CustomModalInjectedProps & Readonly<{ initialStep: Step }>,
) {
  const [step, setStep] = React.useState<Step>(props.initialStep);
  const [source, setSource] = React.useState<Source>('storefront');
  const [command, setCommand] = React.useState('pnpm start');
  const [port, setPort] = React.useState('3000');
  const [environment, setEnvironment] = React.useState('Production');
  const phone = useDeviceType() === 'phone';
  const { setChrome, onClose } = props;
  const index = STEPS.indexOf(step);

  React.useEffect(() => {
    const back =
      index > 0 && step !== 'result'
        ? {
            title: 'Back',
            onPress: () => setStep(STEPS[index - 1]!),
            testID: 'flow-sheet.back',
          }
        : undefined;
    const chrome =
      step === 'start'
        ? {
            title: 'What do you want to deploy?',
            subtitle:
              'Your code, something already built, or an app from the catalog.',
            note: 'Nothing is created until you deploy.' as const,
            primary: { title: 'Continue', onPress: () => setStep('setup') },
          }
        : step === 'setup'
          ? {
              title: 'How should it build?',
              subtitle: 'Set from what Railpack found. Change what you need.',
              note: ['Deploys main on vps-ams', 'No extra cost'] as const,
              primary: { title: 'Deploy', onPress: () => setStep('result') },
            }
          : {
              title: 'storefront is live',
              subtitle: 'Production on vps-ams',
              note: null,
              primary: { title: 'Done', onPress: onClose },
            };
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: step,
      title: chrome.title,
      subtitle: chrome.subtitle,
      headerTop:
        step === 'result' ? (
          <ResultLine />
        ) : (
          <WizardStepDots
            kind="flow"
            currentStepIndex={index}
            stepCount={STEPS.length}
          />
        ),
      footer: (
        <ModalCardFooterActions note={chrome.note}>
          {back ? (
            <RoundButton size="small" display="inverted" {...back} />
          ) : null}
          {step === 'result' ? (
            <RoundButton
              size="small"
              display="inverted"
              title="Open environment"
              onPress={onClose}
            />
          ) : null}
          <RoundButton
            size="small"
            testID="flow-sheet.primary"
            {...chrome.primary}
          />
        </ModalCardFooterActions>
      ),
    });
  }, [index, onClose, setChrome, step]);

  return (
    <CorePluginUiPresentationScope>
      {step === 'start' ? (
        <StartBody source={source} onSource={setSource} />
      ) : step === 'setup' ? (
        <SetupBody
          command={command}
          onCommand={setCommand}
          port={port}
          onPort={setPort}
          environment={environment}
          onEnvironment={setEnvironment}
        />
      ) : (
        <ResultBody phone={phone} />
      )}
    </CorePluginUiPresentationScope>
  );
}

function ResultLine() {
  const { theme } = useUnistyles();
  return (
    <HappierFlowResultLine
      stepCount={STEPS.length}
      colors={{
        ink: theme.colors.text.primary,
        faint: theme.colors.border.strong,
      }}
      gap={theme.space.s6}
      fact={
        <Text variant="meta" style={{ color: theme.colors.text.secondary }}>
          Deployed in 2 min · Deploy log
        </Text>
      }
    />
  );
}

function useBodyStyle() {
  const { theme } = useUnistyles();
  return {
    paddingHorizontal: theme.space.s24,
    paddingBottom: theme.space.s8,
    gap: theme.space.s16,
  } as const;
}

function StartBody(
  props: Readonly<{ source: Source; onSource: (source: Source) => void }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  return (
    <View style={useBodyStyle()}>
      <HappierRadioChoiceList
        theme={pluginTheme}
        accessibilityLabel="Your code"
        value={props.source}
        onChange={(next) => props.onSource(next as Source)}
        options={[
          {
            id: 'storefront',
            title: 'fathom/storefront',
            description: 'Next.js · main · pushed 2 hours ago',
          },
          {
            id: 'billing',
            title: 'fathom/billing-api',
            description: 'Node · main · pushed yesterday',
          },
          {
            id: 'docs',
            title: 'fathom/docs',
            description: 'Static site · main · pushed last week',
          },
        ]}
      />
    </View>
  );
}

function SetupBody(
  props: Readonly<{
    command: string;
    onCommand: (value: string) => void;
    port: string;
    onPort: (value: string) => void;
    environment: string;
    onEnvironment: (value: string) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  return (
    <View style={useBodyStyle()}>
      <HappierField
        label="Start command"
        description="Railpack found Next.js 15"
        theme={pluginTheme}
      >
        <HappierTextField
          label="Start command"
          value={props.command}
          onChangeText={props.onCommand}
          monospace
          theme={pluginTheme}
        />
      </HappierField>
      <HappierField label="Port" theme={pluginTheme}>
        <HappierTextField
          label="Port"
          value={props.port}
          onChangeText={props.onPort}
          monospace
          theme={pluginTheme}
        />
      </HappierField>
      <HappierField label="Environment" theme={pluginTheme}>
        <HappierTextField
          label="Environment"
          value={props.environment}
          onChangeText={props.onEnvironment}
          theme={pluginTheme}
        />
      </HappierField>
    </View>
  );
}

function ResultBody(props: Readonly<{ phone: boolean }>) {
  const { theme } = useUnistyles();
  return (
    <View style={useBodyStyle()}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space.s8,
          paddingHorizontal: theme.space.s12,
          paddingVertical: theme.space.s10,
          borderRadius: theme.borderRadius.md,
          borderWidth: 1,
          borderColor: theme.colors.border.default,
        }}
      >
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: theme.colors.state.success.foreground,
          }}
        />
        <Text
          variant="label"
          style={{ flex: 1, color: theme.colors.text.primary }}
          numberOfLines={1}
        >
          storefront-fathom.vps-ams.app
        </Text>
        <RoundButton
          size="small"
          display="inverted"
          title="Open"
          onPress={() => {}}
        />
      </View>
      <FactStrip
        layout="columns"
        narrow={props.phone}
        facts={[
          { key: 'version', label: 'Version', value: 'b81e0d4' },
          { key: 'commit', label: 'Commit', value: 'fix(api): retry the Stripe webhook' },
          { key: 'deployed', label: 'Deployed', value: 'Just now' },
        ]}
      />
    </View>
  );
}
