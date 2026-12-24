import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useLocalSearchParams } from 'expo-router';
import {
  HappierChoiceField,
  HappierDisclosureToggle,
  HappierField,
  HappierFieldRow,
  HappierFlowResultLine,
  HappierRadioChoiceList,
  HappierSectionRule,
  HappierSegmentedChoice,
  HappierTextField,
  HappierToggle,
} from '@happier-dev/plugin-ui/presentation';
import { useOptionalHappierUiPalette } from '@happier-dev/plugin-ui/environment';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useDeviceType } from '@/utils/platform/responsive';

import { BrandMark } from './flow-parts';

/**
 * Specimen of the flow sheet's shared parts in the real modal frame, with the owner-approved deploy lab's scene data
 * (`.happier/design-lab/deploy-flow-final-1203`): Where (f-c1), Setup (f-d1) and a result, under the `question` head
 * with the flow step dots. `?step=start|setup|result` opens on that step. No sign-in.
 */
export default function FlowSheetScreen() {
  const { step, footer } = useLocalSearchParams<{ step?: string; footer?: string }>();
  const cancelOnly = footer === 'cancel-only';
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
        bodyScroll: 'auto',
        dimensions: { size: 'md' },
        testID: 'flow-sheet',
      },
      props: { initialStep, cancelOnly },
    });
  }, [initialStep, cancelOnly]);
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
  props: CustomModalInjectedProps & Readonly<{ initialStep: Step; cancelOnly?: boolean }>,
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
      step !== 'result'
        ? {
            title: 'Back',
            onPress: () => setStep(STEPS[Math.max(0, index - 1)]!),
            testID: 'flow-sheet.back',
          }
        : undefined;
    const chrome =
      step === 'start'
        ? {
            title: 'Where should storefront run?',
            subtitle: 'You can move it later.',
            note: 'Nothing is created yet' as const,
            primary: { title: 'Continue', onPress: () => setStep('setup') },
          }
        : step === 'setup'
          ? {
              title: 'How should it build?',
              subtitle: 'Set from what Railpack found. Change what you need.',
              note: 'Deploys main on vps-1 · free' as const,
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
      ...(back && !props.cancelOnly ? { back } : {}),
      title: chrome.title,
      subtitle: chrome.subtitle,
      headerTop:
        step === 'result' ? (
          <ResultLine />
        ) : (
          <WizardStepDots
            kind="flow"
            // Where and Setup are the lab's steps 2 and 3 (Source comes first).
            currentStepIndex={index + 1}
            stepCount={STEPS.length}
          />
        ),
      footer: (
        <ModalCardFooterActions note={chrome.note} cancel={props.cancelOnly ? { onPress: onClose } : undefined}>
          {!props.cancelOnly && step === 'result' ? (
            <RoundButton
              display="secondary"
              title="Open environment"
              onPress={onClose}
            />
          ) : null}
          {!props.cancelOnly ? <RoundButton
            testID="flow-sheet.primary"
            {...chrome.primary}
          /> : null}
        </ModalCardFooterActions>
      ),
    });
  }, [index, onClose, setChrome, step, props.cancelOnly]);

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
    paddingHorizontal: useFlowSheetGutterPx(),
    paddingBottom: 0,
    gap: theme.space.s16,
  } as const;
}

type Target = 'machine' | 'server' | 'own' | 'vercel' | 'workers' | 'railway';

function StartBody(
  props: Readonly<{ source: Source; onSource: (source: Source) => void }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const [target, setTarget] = React.useState<Target>('machine');
  const glyph = (name: IconName) => <Icon name={name} size={14} color={theme.colors.text.primary} />;
  return (
    <View style={useBodyStyle()}>
      <HappierRadioChoiceList<Target>
        presentation="rows"
        theme={pluginTheme}
        accessibilityLabel="Where should storefront run?"
        value={target}
        onChange={setTarget}
        options={[
          {
            id: 'machine', title: 'A machine you have', tag: 'Last used',
            description: 'vps-1, vps-ams, build-box · deploys are free', leading: glyph('hard-drives'),
            detail: (
              <HappierField label="Machine" theme={pluginTheme}>
                <HappierChoiceField label="Machine" value="vps-1" onChange={() => undefined}
                  options={[{ value: 'vps-1', label: 'vps-1' }, { value: 'vps-ams', label: 'vps-ams' }]}
                  leading={<BrandMark brand="hetzner" size={16} />} fact={{ text: 'Online', state: 'success' }} theme={pluginTheme} />
              </HappierField>
            ),
          },
          { id: 'server', title: 'A new server', description: 'Created on your Hetzner or DigitalOcean account', leading: glyph('plus') },
          { id: 'own', title: 'Your own server', description: 'Connect one with an install command · free', leading: glyph('laptop') },
          { id: 'vercel', title: 'Vercel', description: 'fathom · Hobby plan', leading: <BrandMark brand="vercel" size={16} /> },
          { id: 'workers', title: 'Cloudflare Workers', description: 'fathom · Free plan', leading: <BrandMark brand="cloudflare" size={16} /> },
          { id: 'railway', title: 'Railway', description: 'fathom · Hobby plan', leading: <BrandMark brand="railway" size={16} /> },
        ]}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 }}>
        <TextLinkButton label="Compare plans" size="body" icon="chart-line" onPress={() => undefined} />
        <TextLinkButton label="More platforms" size="body" icon="puzzle-piece" onPress={() => undefined} />
      </View>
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
  const [production, setProduction] = React.useState(true);
  const [builder, setBuilder] = React.useState<'compose' | 'railpack'>('railpack');
  const [moreOpen, setMoreOpen] = React.useState(false);
  const palette = useOptionalHappierUiPalette(pluginTheme);
  const glyph = (name: IconName, size = 14) => <Icon name={name} size={size} color={theme.colors.text.primary} />;
  const body = useBodyStyle();
  const group = { gap: body.gap } as const;
  // The release connector stands between two field groups and owns its room on both sides.
  return (
    <View style={{ paddingHorizontal: body.paddingHorizontal, paddingBottom: body.paddingBottom }}>
      <View style={group}>
      <HappierFieldRow>
        <HappierField label="Branch" theme={pluginTheme}>
          <HappierChoiceField label="Branch" value="main" onChange={() => undefined}
            options={[{ value: 'main', label: 'main' }]} leading={glyph('git-branch')} fact={{ text: 'default' }} theme={pluginTheme} />
        </HappierField>
        <HappierField label="Build with" theme={pluginTheme}>
          <HappierSegmentedChoice accessibilityLabel="Build with" fill
            segments={(['compose', 'railpack'] as const).map((key) => ({
              key, label: key === 'compose' ? 'Compose file' : 'Automatic', selected: builder === key, disabled: false,
            }))}
            onSelect={(index) => setBuilder(index === 0 ? 'compose' : 'railpack')}
            colors={{
              track: palette?.segmentTrack ?? pluginTheme.colors.surface,
              thumb: palette?.segmentThumb ?? pluginTheme.colors.surface,
              ...(palette?.segmentThumbLift ? { thumbLift: palette.segmentThumbLift } : {}),
              label: pluginTheme.colors.secondaryText,
              activeLabel: pluginTheme.colors.text,
              focusRing: pluginTheme.colors.focus,
            }} />
        </HappierField>
      </HappierFieldRow>
      <HappierFieldRow>
        <HappierField label="Start command" hint="Railpack found Next.js 15" theme={pluginTheme}>
          <HappierTextField label="Start command" value={props.command} onChangeText={props.onCommand} monospace theme={pluginTheme} />
        </HappierField>
        <HappierField label="Port" theme={pluginTheme}>
          <HappierTextField label="Port" value={props.port} onChangeText={props.onPort} monospace theme={pluginTheme} />
        </HappierField>
      </HappierFieldRow>
      <View style={{ marginTop: theme.space.s2 }}>
        <HappierDisclosureToggle label="More build settings" summary="app folder, framework · as found" size="body"
          open={moreOpen} onPress={() => setMoreOpen((open) => !open)}
          caret={<Icon name={moreOpen ? 'caret-down' : 'caret-right'} size={12} color={theme.colors.text.tertiary} />} />
      </View>
      </View>
      <HappierSectionRule theme={pluginTheme} variant="connector" mark={(ink) => <Icon name="hard-drives" size={ink.size} color={ink.color} />}
        prefix={['Release', 'on']} label="vps-1" />
      <View style={group}>
      <HappierFieldRow>
        <HappierField label="Machine" theme={pluginTheme}>
          <HappierChoiceField label="Machine" value="vps-1" onChange={() => undefined}
            options={[{ value: 'vps-1', label: 'vps-1' }]} leading={<BrandMark brand="hetzner" size={16} />}
            fact={{ text: 'Online', state: 'success' }} theme={pluginTheme} />
        </HappierField>
        <HappierField label="Looked after by" theme={pluginTheme}>
          <HappierChoiceField label="Looked after by" value="maya-mbp" onChange={() => undefined}
            options={[{ value: 'maya-mbp', label: 'maya-mbp' }]} leading={glyph('laptop')} fact={{ text: 'Free' }} theme={pluginTheme} />
        </HappierField>
      </HappierFieldRow>
      <HappierFieldRow>
        <HappierField label="Environment" theme={pluginTheme}>
          <HappierTextField label="Environment" value={props.environment} onChangeText={props.onEnvironment} theme={pluginTheme} />
        </HappierField>
        <HappierField label="Who may deploy" theme={pluginTheme}>
          <HappierChoiceField label="Who may deploy" value="managers" onChange={() => undefined}
            options={[{ value: 'managers', label: 'Project managers' }]} theme={pluginTheme} />
        </HappierField>
      </HappierFieldRow>
      <HappierFieldRow>
        <HappierField label="Restarts" theme={pluginTheme}>
          <HappierChoiceField label="Restarts" value="always" onChange={() => undefined}
            options={[{ value: 'always', label: 'Always' }]} theme={pluginTheme} />
        </HappierField>
        <HappierField label="Production" hint="Marked as production wherever it appears" theme={pluginTheme}>
          <HappierToggle label="Production" value={production} onChange={setProduction} theme={pluginTheme} />
        </HappierField>
      </HappierFieldRow>
      </View>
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
