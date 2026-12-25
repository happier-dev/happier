import * as React from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import { ScopedTheme, useUnistyles } from 'react-native-unistyles';
import { useLocalSearchParams } from 'expo-router';
import {
  AlwaysOnPlacementChoice,
  AlwaysOnWakeView,
  CloudCheckPackDetail,
  ManagedServerBillingBlock,
  type AlwaysOnOffer,
  type AlwaysOnPlacement,
} from '@happier-dev/plugin-ui';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { Text } from '@/components/ui/text/Text';

/**
 * Static specimen of the Always-On owners (lab always-on-coherence-v6-1203): the real shared components at static
 * props, one block per lab state, `?theme=dark` for dark. No sign-in. Offers are what `resolveAlwaysOnOffer` returns
 * for a Home selling Always-On, an Account already on it, and a self-hosted Home (`plans: []`).
 */
const PRICE = { amount: '$19', amountMinor: 1900, currency: 'USD' };
const FREE = {
  kind: 'hosted',
  homeName: 'Fathom Cloud',
  status: 'available',
  price: PRICE,
  includedManagedServers: 3,
  includedServerMonitors: 25,
  managedServerCapacity: 0,
  planName: 'Pro',
  planId: null,
  activeManagedServers: 0,
  extraServerPrice: { amount: '$4', amountMinor: 400, currency: 'USD' },
  managedServerAddOnUnits: 0,
  checkPack: null,
  activeServerMonitors: 0,
  serverMonitorCapacity: 0,
  serverMonitorAddOnUnits: 0,
  voiceMinutesPerMonth: null,
  machines: null,
  agentsAtOnce: null,
} satisfies AlwaysOnOffer;
const ACTIVE: AlwaysOnOffer = { ...FREE, status: 'active', managedServerCapacity: 3 };
const SELF_HOSTED: AlwaysOnOffer = {
  kind: 'selfHosted',
  homeName: 'home.fathom.dev',
};

export default function AlwaysOnSpecimenScreen() {
  const { theme } = useLocalSearchParams<{ theme?: string }>();
  if (!isDevRouteEnabled()) return null;
  return (
    <ScopedTheme name={theme === 'dark' ? 'dark' : 'light'}>
      <CorePluginUiPresentationScope>
        <AlwaysOnSpecimen />
      </CorePluginUiPresentationScope>
    </ScopedTheme>
  );
}

/** The flow field row's stacking point: below it the sheet is a phone sheet. */
function useCompact(): boolean {
  return useWindowDimensions().width < 520;
}

function Placement(
  props: Readonly<{
    offer: AlwaysOnOffer;
    initial: AlwaysOnPlacement;
    focus: 'channels' | 'monitoring';
    overCap?: boolean;
    testID: string;
  }>,
) {
  const [value, setValue] = React.useState(props.initial);
  const compact = useCompact();
  const channels = props.focus === 'channels';
  return (
    <AlwaysOnPlacementChoice
      offer={props.offer}
      value={value}
      onChange={setValue}
      focus={props.focus}
      machineDescription={
        channels
          ? 'One of your machines listens while it’s online.'
          : 'Checks run from one of your machines while it’s online.'
      }
      alwaysOnDescription={
        props.offer.kind === 'selfHosted'
          ? 'Your own server (home.fathom.dev) listens around the clock, even when your machines sleep.'
          : channels
            ? 'Listens around the clock, even when every machine sleeps.'
            : 'Checks from Fathom Cloud, even when every machine sleeps.'
      }
      {...(props.overCap
        ? {
            alwaysOnDetail: (
              <CloudCheckPackDetail
                includedServerMonitors={25}
                pack={{
                  checks: 25,
                  price: { amount: '$5', amountMinor: 500, currency: 'USD' },
                }}
              />
            ),
          }
        : {})}
      compact={compact}
      accessibilityLabel={
        channels ? 'Where should Telegram listen?' : 'Where it runs'
      }
      testIDPrefix={props.testID}
    />
  );
}

function AlwaysOnSpecimen() {
  const { theme } = useUnistyles();
  const compact = useCompact();
  const caption = (words: string) => (
    <Text
      variant="meta"
      emphasis="medium"
      style={{
        color: theme.colors.text.tertiary,
        marginBottom: theme.space.s10,
        marginTop: theme.space.s32,
      }}
    >
      {words}
    </Text>
  );
  const machine = {
    title: 'dev-box-2 is online',
    summary: 'Woke in 41 s · the agent is reading the repo',
    elapsed: '0:41',
    facts: [
      { label: 'Binding', value: 'Direct messages → Ops agent' },
      { label: 'Runs on', value: 'ops-pool · Machine pool' },
      { label: 'Listener', value: 'Always-On on Fathom Cloud' },
      {
        label: 'Message',
        value: 'Delivered to the agent, end-to-end encrypted',
      },
    ],
  };
  return (
    <ScrollView
      testID="always-on-specimen"
      style={{ flex: 1, backgroundColor: theme.colors.surface.base }}
      contentContainerStyle={{
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s24,
        alignItems: 'center',
      }}
    >
      <View style={{ width: '100%', maxWidth: 512 }}>
        {caption(
          'Channels · Where should it listen? · Free (Always-On chosen)',
        )}
        <Placement
          offer={FREE}
          initial="alwaysOn"
          focus="channels"
          testID="ch-free"
        />
        {caption('Channels · On a machine chosen')}
        <Placement
          offer={FREE}
          initial="machine"
          focus="channels"
          testID="ch-local"
        />
        {caption('Channels · Always-On Active')}
        <Placement
          offer={ACTIVE}
          initial="alwaysOn"
          focus="channels"
          testID="ch-active"
        />
        {caption('Channels · Self-hosted (plans: [])')}
        <Placement
          offer={SELF_HOSTED}
          initial="alwaysOn"
          focus="channels"
          testID="ch-self"
        />
        {caption('Monitoring · Where it runs · over cap')}
        <Placement
          offer={ACTIVE}
          initial="alwaysOn"
          focus="monitoring"
          overCap
          testID="mon-pack"
        />
        {caption('Deployments · Runs on · billing (Free)')}
        <ManagedServerBillingBlock
          offer={FREE}
          activeManagedServers={0}
          locale="en"
          testID="billing-free"
        />
        {caption('Deployments · Runs on · billing (4th server)')}
        <ManagedServerBillingBlock
          offer={ACTIVE}
          activeManagedServers={3}
          locale="en"
          extraServerPrice={{ amount: '$4', amountMinor: 400, currency: 'USD' }}
          testID="billing-extra"
        />
      </View>
      <View style={{ width: '100%', maxWidth: 872 }}>
        {caption('2 AM Wake · waking')}
        <AlwaysOnWakeView
          compact={compact}
          homeName="Fathom Cloud"
          current="agentWorking"
          testID="wake-waking"
          stepTimes={{
            received: '02:13:08',
            statusNoteSent: '02:13:09',
            waking: '02:13:10',
          }}
          machine={machine}
          channel={{
            title: '@fathom_ops_bot · direct message',
            agentTyping: true,
            messages: [
              {
                kind: 'incoming',
                text: 'prod checkout is 500ing, can you look?',
                meta: 'Ana · 02:13',
              },
              {
                kind: 'statusNote',
                text: 'Waking dev-box-2. The Ops agent will answer here in about a minute.',
                meta: 'Status note from Fathom Cloud',
              },
            ],
          }}
        />
        {caption('2 AM Wake · replied')}
        <AlwaysOnWakeView
          compact={compact}
          homeName="Fathom Cloud"
          current="replied"
          testID="wake-replied"
          stepTimes={{
            received: '02:13:08',
            statusNoteSent: '02:13:09',
            waking: '02:13:10',
            agentWorking: '02:13:51',
            replied: '02:13:55',
          }}
          machine={{
            ...machine,
            summary: 'Woke in 41 s · restarted Redis pool & verified HTTP 200',
            elapsed: '0:47',
          }}
          channel={{
            title: '@fathom_ops_bot · direct message',
            agentTyping: false,
            messages: [
              {
                kind: 'incoming',
                text: 'prod checkout is 500ing, can you look?',
                meta: 'Ana · 02:13',
              },
              {
                kind: 'statusNote',
                text: 'Waking dev-box-2. The Ops agent will answer here in about a minute.',
                meta: 'Status note from Fathom Cloud',
              },
              {
                kind: 'reply',
                text: 'Found it — Redis connection pool was exhausted on checkout-api. Restarted the pool and verified /checkout is returning 200 again.',
                meta: 'End-to-end encrypted reply from dev-box-2 · 02:13',
              },
            ],
          }}
        />
      </View>
    </ScrollView>
  );
}
