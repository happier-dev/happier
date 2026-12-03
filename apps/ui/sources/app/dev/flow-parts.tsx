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
  HappierToggle,
} from '@happier-dev/plugin-ui/presentation';

import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { useBundledPluginBrandPresentation } from '@/components/plugins/shared/installedPluginBrandPresentation';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { Text } from '@/components/ui/text/Text';

/**
 * Static specimen of the flow form parts with the data of the scenes that define them in the owner-approved deploy
 * lab (`.happier/design-lab/deploy-flow-final-1203`: f-b4, f-c1, f-c3, f-d1, f-d3, f-d4, f-d5, f-d8, f-d11, f-d12).
 * The real shared owners at static props; brand marks come from the bundled plugin brand owner. `?theme=dark` for
 * dark. No sign-in.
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

/** The bundled plugin whose packaged mark stands for each brand the scenes show. */
const BRAND_PLUGINS = {
  vercel: ['happier.machine.vercel', 'Vercel'],
  railway: ['happier.machine.railway', 'Railway'],
  cloudflare: ['happier.provider.cloudflare-ai-gateway', 'Cloudflare'],
  github: ['happier.scm.forge.github', 'GitHub'],
  hetzner: ['happier.machine.hetzner', 'Hetzner'],
} as const;

/** A brand's packaged mark at a scene's size, through the one bundled-brand owner. */
function BrandMark(props: Readonly<{ brand: keyof typeof BRAND_PLUGINS; size: number }>) {
  const [pluginId, name] = BRAND_PLUGINS[props.brand];
  const brand = useBundledPluginBrandPresentation(pluginId, name);
  if (!brand) return <View style={{ width: props.size, height: props.size }} />;
  return <HappierBrandMark brand={brand} pixelSize={props.size} externallyLabelled />;
}

type Target = 'machine' | 'server' | 'own' | 'vercel' | 'workers' | 'railway';
type Provider = 'mine' | 'server';

function FlowParts() {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const [target, setTarget] = React.useState<Target>('machine');
  const [command, setCommand] = React.useState('pnpm start');
  const [port, setPort] = React.useState('3000');
  const [environment, setEnvironment] = React.useState('Production');
  const [production, setProduction] = React.useState(true);
  const [source, setSource] = React.useState<Provider | null>(null);
  const glyph = (name: IconName, size = 14) => <Icon name={name} size={size} color={theme.colors.text.primary} />;
  const fact = (name: IconName) => <Icon name={name} size={13} color={theme.colors.text.tertiary} />;
  const scene = (words: string) => (
    <Text variant="meta" emphasis="medium" style={{ color: theme.colors.text.tertiary, marginTop: theme.space.s32, marginBottom: theme.space.s10 }}>
      {words}
    </Text>
  );
  return (
    <ScrollView
      testID="flow-parts-specimen"
      style={{ flex: 1, backgroundColor: theme.colors.surface.base }}
      contentContainerStyle={{ paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s24, alignItems: 'center' }}
    >
      <View style={{ width: '100%', maxWidth: 512 }}>
        <PageHeader title="Flow parts" description="The shared flow parts with the deploy lab's scene data." />

        {scene('f-b4 · state row, first level')}
        <View testID="flow-parts-b4" style={{ borderWidth: 1, borderColor: theme.colors.border.default, borderRadius: theme.borderRadius.lg,
          paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s14 }}>
          <HappierInlineStateRow theme={pluginTheme} testID="inline-state-list" placement="list"
            leading={<Icon name="github-logo" size={20} color={theme.colors.text.secondary} />}
            title="Connect GitHub to see your repositories" subtitle="Or paste a public link above."
            action={{ label: 'Connect GitHub', onPress: () => {}, variant: 'primary' }} />
        </View>

        {scene('f-c1 · choice rows')}
        <HappierRadioChoiceList<Target>
          presentation="rows"
          accessibilityLabel="Where should storefront run?"
          value={target}
          onChange={setTarget}
          theme={pluginTheme}
          testIDPrefix="flow-parts-target"
          options={[
            {
              id: 'machine', title: 'A machine you have', tag: 'Last used',
              description: 'vps-1, vps-ams, build-box · deploys are free', leading: glyph('hard-drives'),
              detail: (
                <HappierField label="Machine" theme={pluginTheme}>
                  <HappierChoiceField label="Machine" value="vps-1" onChange={() => undefined}
                    options={[{ value: 'vps-1', label: 'vps-1' }, { value: 'vps-ams', label: 'vps-ams' }]}
                    leading={<BrandMark brand="hetzner" size={16} />} theme={pluginTheme} />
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

        {scene('f-d2 · choice rows with a price (Looked after by)')}
        <HappierRadioChoiceList<Provider>
          presentation="rows"
          accessibilityLabel="Looked after by"
          value={source}
          onChange={setSource}
          theme={pluginTheme}
          testIDPrefix="flow-parts-keeper"
          options={[
            { id: 'mine', title: 'maya-mbp', description: 'Starts, stops and checks it while it is online', trailing: 'Free', leading: glyph('laptop') },
            { id: 'server', title: 'Happier Cloud', description: 'Starts, reboots and watches it around the clock, even when your devices are off', trailing: '+$4', trailingUnit: '/mo', leading: glyph('cloud') },
          ]}
        />

        {scene('f-d1 · fields, hints, pairs and the release connector')}
        <View style={{ gap: theme.space.s16 }}>
          <HappierFieldRow testID="flow-parts-pair-command">
            <HappierField label="Start command" hint="Railpack found Next.js 15" theme={pluginTheme}>
              <HappierTextField label="Start command" value={command} onChangeText={setCommand} monospace theme={pluginTheme} />
            </HappierField>
            <HappierField label="Port" theme={pluginTheme}>
              <HappierTextField label="Port" value={port} onChangeText={setPort} monospace theme={pluginTheme} />
            </HappierField>
          </HappierFieldRow>
        </View>
        <HappierSectionRule theme={pluginTheme} variant="connector" mark={glyph('hard-drives', 12)}
          prefix={['Release', 'on']} label="vps-1" testID="release-connector" />
        <View style={{ gap: theme.space.s16 }}>
          <HappierFieldRow>
            <HappierField label="Environment" theme={pluginTheme}>
              <HappierTextField label="Environment" value={environment} onChangeText={setEnvironment} theme={pluginTheme} />
            </HappierField>
            <HappierField label="Who may deploy" theme={pluginTheme}>
              <HappierChoiceField label="Who may deploy" value="managers" onChange={() => undefined}
                options={[{ value: 'managers', label: 'Project managers' }, { value: 'members', label: 'Project members' }]} theme={pluginTheme} />
            </HappierField>
          </HappierFieldRow>
          <HappierFieldRow>
            <HappierField label="Restarts" theme={pluginTheme}>
              <HappierChoiceField label="Restarts" value="always" onChange={() => undefined}
                options={[{ value: 'always', label: 'Always' }, { value: 'failure', label: 'On failure' }]} theme={pluginTheme} />
            </HappierField>
            <HappierField label="Production" hint="Marked as production wherever it appears" theme={pluginTheme}>
              <HappierToggle label="Production" value={production} onChange={setProduction} theme={pluginTheme} />
            </HappierField>
          </HappierFieldRow>
        </View>

        {scene('f-d8 · connector with the platform and its account')}
        <HappierSectionRule theme={pluginTheme} variant="connector" mark={<BrandMark brand="vercel" size={12} />}
          prefix={['Release', 'on']} label="Vercel" account="fathom" testID="release-connector-platform" />

        {scene('f-d12 · Deploy with these? (review card)')}
        <HappierDecisionBlock theme={pluginTheme} divided title="Deploy with these?" lead="Three things Setup didn’t show yet." testID="flow-parts-review">
          <View style={{ gap: theme.space.s10 }}>
            {([
              ['warning', 'Vercel can’t see fathom/storefront yet', 'Give Vercel’s GitHub app access, or deploy by Upload.'],
              ['git-branch', 'Deploys main', 'Vercel hasn’t confirmed main as its production branch.'],
              ['hard-drives', 'A step runs on vps-ams', 'Happier reaches Vercel from this Machine.'],
            ] as const).map(([icon, title, what]) => (
              <View key={title} style={{ flexDirection: 'row', gap: theme.space.s12 }}>
                <View style={{ paddingTop: 1 }}><Icon name={icon} size={16} color={theme.colors.text.secondary} /></View>
                <View style={{ flex: 1, gap: theme.space.s2 }}>
                  <Text variant="body" style={{ color: theme.colors.text.primary }}>{title}</Text>
                  <Text variant="meta" style={{ color: theme.colors.text.tertiary }}>{what}</Text>
                </View>
              </View>
            ))}
          </View>
        </HappierDecisionBlock>

        {scene('f-d4 · token information (quiet box, title only)')}
        <HappierDecisionBlock theme={pluginTheme} frame="quiet" title="How Happier Cloud protects this Hetzner token" testID="flow-parts-token">
          <HappierMetadata presentation="leaders" theme={pluginTheme} entries={[
            { label: 'used for', value: 'start, reboot and checks for vps-1', glyph: fact('lightning') },
            { label: 'your sessions', value: 'stay end-to-end encrypted', glyph: fact('chat-circle') },
            { label: 'remove anytime', value: 'Settings → Secrets', glyph: fact('arrow-counter-clockwise') },
          ]} />
        </HappierDecisionBlock>

        {scene('f-d3 · billing block (quiet box, lapse line)')}
        <HappierDecisionBlock theme={pluginTheme} divided frame="quiet" title="Happier Cloud needs Pro · Always-On" price="$19" priceUnit="/mo"
          lead="Looking after servers around the clock needs Always-On." footnote="If Pro ends, Happier Cloud stops looking after it." testID="flow-parts-billing">
          <HappierMetadata presentation="leaders" theme={pluginTheme} entries={[
            { label: 'servers looked after', value: '3 included, +$4 each extra', glyph: fact('hard-drives') },
            { label: 'cloud checks', value: '25, around the clock', glyph: fact('pulse') },
            { label: 'channels & triggers', value: '24/7, even when your devices are off', glyph: fact('lightning') },
            { label: 'deploys with no machine online', value: 'Vercel, Railway, Cloudflare', glyph: fact('cloud') },
            { label: 'voice', value: '60 min a month', glyph: fact('chat-circle') },
            { label: 'capacity', value: '50 machines · 250 agents at once', glyph: fact('cpu') },
          ]} />
        </HappierDecisionBlock>

        {scene('f-d5 · extra server')}
        <HappierDecisionBlock theme={pluginTheme} divided title="Add a 4th managed server" price="+$4" priceUnit="/mo"
          lead="Your 3 servers included in Always-On are in use." footnote="If Pro ends, Happier Cloud stops looking after it." testID="flow-parts-extra" />

        {scene('Price lines')}
        <HappierMetadata presentation="prices" theme={pluginTheme}
          entries={[{ label: 'Pro · Always-On', value: '$19', unit: '/mo', description: 'Replaces Plus ($6.99/mo) from today.' }]}
          total={{ label: 'Due today', value: '$8.40', description: 'Prorated to Jan 2, then $19 every month.' }} />
      </View>
    </ScrollView>
  );
}
