import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { ScopedTheme, useUnistyles } from 'react-native-unistyles';
import { useLocalSearchParams } from 'expo-router';
import {
  HappierChoiceField,
  HappierDecisionBlock,
  HappierField,
  HappierFieldRow,
  HappierInlineStateRow,
  HappierMetadata,
  HappierRadioChoiceList,
  HappierSectionRule,
  HappierTextField,
} from '@happier-dev/plugin-ui/presentation';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { Text } from '@/components/ui/text/Text';

/**
 * Static specimen of the flow form parts (UI SYSTEM, lab coherence-system-r3-1203 r3e, plans-system-1203 r2,
 * always-on-coherence-v6-1203): the real shared owners at static props, `?theme=dark` for dark. No sign-in.
 */
export default function FlowPartsScreen() {
  const { theme } = useLocalSearchParams<{ theme?: string }>();
  if (!isDevRouteEnabled()) return null;
  return (
    <ScopedTheme name={theme === 'dark' ? 'dark' : 'light'}>
      <CorePluginUiPresentationScope>
        <FlowParts />
      </CorePluginUiPresentationScope>
    </ScopedTheme>
  );
}

type Target = 'vercel' | 'workers' | 'pages' | 'railway' | 'machine';
type CheckKind = 'http' | 'tcp' | 'ping';

function FlowParts() {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const [target, setTarget] = React.useState<Target>('machine');
  const [kind, setKind] = React.useState<CheckKind>('http');
  const [address, setAddress] = React.useState('https://fathom.dev/checkout');
  const [command, setCommand] = React.useState('pnpm start');
  const [port, setPort] = React.useState('3000');
  const [consent, setConsent] = React.useState(true);
  const glyph = (name: IconName, size = 14) => (
    <Icon name={name} size={size} color={theme.colors.text.secondary} />
  );
  const fact = (name: IconName) => (
    <Icon name={name} size={13} color={theme.colors.text.tertiary} />
  );
  const caption = (words: string) => (
    <Text
      variant="meta"
      emphasis="medium"
      style={{
        color: theme.colors.text.tertiary,
        marginBottom: theme.space.s10,
      }}
    >
      {words}
    </Text>
  );
  return (
    <ScrollView
      testID="flow-parts-specimen"
      style={{ flex: 1, backgroundColor: theme.colors.surface.base }}
      contentContainerStyle={{
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s24,
        alignItems: 'center',
      }}
    >
      <View style={{ width: '100%', maxWidth: 512 }}>
        <PageHeader
          title="Flow parts"
          description="Field rows, choice rows, separators, facts and the decision block."
        />

        {caption('Inline state · nested in a choice')}
        <HappierRadioChoiceList
          presentation="rows" accessibilityLabel="Connect a deployment target"
          value="vercel" onChange={() => {}} theme={pluginTheme}
          options={[{ id: 'vercel', title: 'Vercel', leading: glyph('caret-up'), detail: (
            <HappierInlineStateRow theme={pluginTheme} testID="inline-state-nested"
              title="Connect Vercel to deploy here" subtitle="Use your Vercel account."
              action={{ label: 'Connect', onPress: () => {}, variant: 'secondary' }}
              linkAction={{ label: 'Learn more', onPress: () => {} }} />
          ) }]} />
        <View style={{ height: theme.space.s20 }} />
        {caption('Inline state · top-level list')}
        <View style={{ borderWidth: 1, borderColor: theme.colors.border.strong, borderRadius: pluginTheme.radii.panel,
          padding: theme.space.s14, marginBottom: theme.space.s20 }}>
          <HappierInlineStateRow theme={pluginTheme} testID="inline-state-list"
            leading={glyph('github-logo', 16)} title="Connect GitHub to see your repositories"
            subtitle="Choose repositories from your account."
            action={{ label: 'Connect', onPress: () => {}, variant: 'primary' }} />
        </View>

        {caption('Field row')}
        <HappierFieldRow>
          <HappierField label="Start command" theme={pluginTheme}>
            <HappierTextField
              label="Start command"
              value={command}
              onChangeText={setCommand}
              monospace
              theme={pluginTheme}
            />
          </HappierField>
          <HappierField label="Port" theme={pluginTheme}>
            <HappierTextField
              label="Port"
              value={port}
              onChangeText={setPort}
              monospace
              theme={pluginTheme}
            />
          </HappierField>
        </HappierFieldRow>
        <View style={{ height: theme.space.s16 }} />
        <HappierFieldRow proportion="compactStart">
          <HappierField label="Kind" theme={pluginTheme}>
            <HappierChoiceField
              label="Kind"
              value={kind}
              onChange={(next) => setKind(next as CheckKind)}
              options={[
                { value: 'http', label: 'HTTP' },
                { value: 'tcp', label: 'TCP' },
                { value: 'ping', label: 'Ping' },
              ]}
              leading={glyph('globe')}
              theme={pluginTheme}
            />
          </HappierField>
          <HappierField label="Address" theme={pluginTheme}>
            <HappierTextField
              label="Address"
              value={address}
              onChangeText={setAddress}
              monospace
              theme={pluginTheme}
            />
          </HappierField>
        </HappierFieldRow>

        <HappierSectionRule
          theme={pluginTheme}
          variant="connector"
          mark={glyph('caret-up', 12)}
          prefix="Release on"
          label="Vercel · fathom"
          testID="release-connector"
        />

        {caption('Choice rows')}
        <HappierRadioChoiceList<Target>
          presentation="rows"
          accessibilityLabel="Where should storefront run?"
          value={target}
          onChange={setTarget}
          theme={pluginTheme}
          testIDPrefix="flow-parts-target"
          options={[
            {
              id: 'vercel',
              title: 'Vercel',
              description: 'fathom · Hobby plan',
              trailing: '$0',
              leading: glyph('caret-up'),
            },
            {
              id: 'workers',
              title: 'Cloudflare Workers',
              description: 'fathom · Free plan',
              trailing: '$0',
              leading: glyph('cloud'),
            },
            {
              id: 'pages',
              title: 'Cloudflare Pages',
              description: 'Static sites only; storefront runs a server',
              disabled: true,
              leading: glyph('cloud'),
            },
            {
              id: 'railway',
              title: 'Railway',
              description: 'Not connected · Hobby plan',
              trailing: '$5',
              trailingUnit: '/mo',
              leading: glyph('cube'),
            },
            {
              id: 'machine',
              title: 'A machine',
              tag: 'Last used',
              description: 'One of your own servers · no extra cost',
              leading: glyph('hard-drives'),
              detail: (
                <HappierField label="Machine" theme={pluginTheme}>
                  <HappierChoiceField
                    label="Machine"
                    value="vps-ams"
                    onChange={() => undefined}
                    options={[
                      { value: 'vps-ams', label: 'vps-ams' },
                      { value: 'build-box', label: 'build-box' },
                    ]}
                    leading={glyph('hard-drives')}
                    theme={pluginTheme}
                  />
                </HappierField>
              ),
            },
          ]}
        />

        <HappierSectionRule theme={pluginTheme} />

        {caption('Leaders · receipt')}
        <HappierMetadata
          presentation="leaders"
          theme={pluginTheme}
          entries={[
            {
              label: 'size',
              value: 'CX32 · 4 vCPU · 8 GB',
              glyph: fact('cpu'),
            },
            { label: 'location', value: 'Falkenstein', glyph: fact('globe') },
            { label: 'image', value: 'Ubuntu 24.04', glyph: fact('stack') },
            { label: 'network', value: 'IPv4 + IPv6', glyph: fact('link') },
            {
              label: 'keep it',
              value: 'Until deleted',
              glyph: fact('calendar'),
            },
          ]}
          total={{ label: 'per month', value: '$7.59' }}
        />

        <HappierSectionRule theme={pluginTheme} />

        {caption('Compare · Now | With')}
        <HappierMetadata
          presentation="compare"
          theme={pluginTheme}
          columns={['Now · Plus', 'With Pro']}
          entries={[
            {
              label: 'cloud history',
              value: '1 year',
              nextValue: '1 year+',
              glyph: fact('clock-counter-clockwise'),
            },
            {
              label: 'preview links',
              value: '50 GB/mo',
              nextValue: '250 GB/mo',
              glyph: fact('eye'),
            },
            {
              label: 'always-on',
              value: 'self-host',
              nextValue: '24/7',
              glyph: fact('lightning'),
            },
            {
              label: 'uptime checks',
              value: 'self-host',
              nextValue: '25',
              glyph: fact('pulse'),
            },
            {
              label: 'machines',
              value: 'unlimited',
              nextValue: 'unlimited',
              glyph: fact('laptop'),
            },
          ]}
        />

        <HappierSectionRule theme={pluginTheme} />

        {caption('Price lines')}
        <HappierMetadata
          presentation="prices"
          theme={pluginTheme}
          entries={[
            {
              label: 'Pro · Always-On',
              value: '$19',
              unit: '/mo',
              description: 'Replaces Plus ($6.99/mo) from today.',
            },
          ]}
          total={{
            label: 'Due today',
            value: '$8.40',
            description: 'Prorated to Jan 2, then $19 every month.',
          }}
        />

        <HappierSectionRule theme={pluginTheme} />

        {caption('Decision block')}
        <HappierDecisionBlock
          theme={pluginTheme}
          title="How Happier Cloud protects this token"
          lead="Encrypted at rest and scoped only to this Telegram connection."
          consent={{
            label: 'Allow Happier Cloud to use this bot token',
            value: consent,
            onChange: setConsent,
          }}
        >
          <HappierMetadata
            presentation="leaders"
            theme={pluginTheme}
            entries={[
              {
                label: 'used for',
                value: 'Listening & wake notices only',
                glyph: fact('lightning'),
              },
              {
                label: 'agent replies',
                value: 'Stay end-to-end encrypted',
                glyph: fact('chat-circle'),
              },
              {
                label: 'revoke anytime',
                value: 'Settings → Secrets',
                glyph: fact('arrow-counter-clockwise'),
              },
            ]}
          />
        </HappierDecisionBlock>
        <View style={{ height: theme.space.s24 }} />
        <HappierDecisionBlock
          theme={pluginTheme}
          divided
          title="Managed server"
          price="$7.59"
          priceUnit="/mo"
          lead="Billed monthly by Hetzner to fathom-infra · cancel any time"
        />
      </View>
    </ScrollView>
  );
}
