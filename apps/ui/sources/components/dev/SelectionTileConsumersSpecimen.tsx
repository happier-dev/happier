import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { MachineProvisionerSections, MachineProvisionerFlowTiles } from '@/components/settings/machines/managed/MachineProvisionerSections';
import { ManagedImageTiles, ManagedLocationGroup, ManagedNetworkGroup } from '@/components/settings/machines/managed/ManagedChoiceSections';
import type { ManagedProvisionerCard } from '@/components/settings/machines/managed/managedMachineDisplay';
import { CodeReferencesPanel } from '@/components/workspaces/files/intelligence/CodeReferencesPanel';
import { createCodeIntelligenceController } from '@/sync/domains/workspaces/languageIntelligence/createCodeIntelligenceController';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { PublicProfileReview } from '@/components/settings/account/publicProfile/PublicProfileReview';
import { ServerReachabilityRemediationCard } from '@/components/settings/server/sections/ServerReachabilityRemediationCard';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { useDeviceType } from '@/utils/platform/responsive';

const noop = () => {};
const cards: readonly ManagedProvisionerCard[] = [
  { id: 'docker', title: 'Docker container', description: 'An isolated container on your computer', location: 'local', acquire: 'daemon',
    mark: size => <Icon name="cube" size={size} />, canSetUpHere: true, status: { tone: 'ready', label: 'Ready' },
    action: { kind: 'choose', label: 'Choose', onPress: noop } },
  { id: 'lima', title: 'Lima VM', description: 'A Linux machine on your Mac', location: 'local', acquire: 'daemon',
    mark: size => <Icon name="laptop" size={size} />, canSetUpHere: true, status: { tone: 'none', label: 'Not installed' },
    action: { kind: 'repair', repair: 'install', label: 'Install', onPress: noop } },
  { id: 'cloud', title: 'Vercel', description: 'A fresh workspace on your account', location: 'cloud', acquire: 'account',
    enrollmentRole: 'sandbox', mark: size => <Icon name="cloud" size={size} />, canSetUpHere: true,
    status: { tone: 'ready', label: 'Connected' }, action: { kind: 'choose', label: 'Choose', onPress: noop } },
];

/** Real consumers at static presentation inputs; only the language-server transport is a fixture boundary. */
export function SelectionTileConsumersSpecimen({ consumer }: Readonly<{ consumer: string }>) {
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  const [image, setImage] = React.useState('ubuntu');
  const [location, setLocation] = React.useState('ams');
  const [network, setNetwork] = React.useState('dual');
  const [selected, setSelected] = React.useState<string | null>(consumer === 'oneoff-vercel' ? 'cloud' : 'docker');
  return <ScrollView testID={`tile-consumers-${consumer}`} style={{ flex: 1, backgroundColor: theme.colors.surface.base }}
    contentContainerStyle={{ padding: theme.space.s20, alignItems: 'center' }}>
    <View style={{ width: '100%', maxWidth: 720, gap: theme.space.s16 }}>
      <PageHeader title="Compact choice consumers" description="Presentation fixtures. Actions make no external changes." />
      <ListPresentationProvider value="page" pageInsets="contained">
        {consumer === 'machine' ? <MachineProvisionerSections testID="tile-consumer-machine" cards={cards} compact={phone}
          localTitle="On your computer" localDescription="Managed from maya-mbp" /> : null}
        {consumer === 'oneoff' || consumer === 'oneoff-vercel' ? <MachineProvisionerFlowTiles cards={cards} controllerName="maya-mbp" compact={phone}
          selectedId={selected} onSelect={setSelected} onOpenIsolation={noop} testID="tile-consumer-oneoff" /> : null}
        {consumer === 'choices' ? <>
          <ManagedImageTiles testID="tile-consumer-image" images={[
            { id: 'ubuntu', name: 'Ubuntu 24.04', description: 'Long-term support' },
            { id: 'debian', name: 'Debian 12', description: 'Stable release' },
          ]} value={image} onChange={setImage} />
          <ManagedLocationGroup title="Location" testID="tile-consumer-location" locations={[
            { id: 'ams', city: 'Amsterdam', country: 'Netherlands', countryCode: 'NL' },
            { id: 'hel', city: 'Helsinki', country: 'Finland', countryCode: 'FI' },
          ]} value={location} onChange={setLocation} />
          <ManagedNetworkGroup title="Networking" testID="tile-consumer-network" networks={[
            { id: 'dual', name: 'IPv4 and IPv6' }, { id: 'v6', name: 'IPv6 only' },
          ]} value={network} onChange={setNetwork} />
        </> : null}
        {consumer === 'calls' ? <CallTargets /> : null}
        {consumer === 'buttons' ? <View style={{ alignItems: 'flex-start', gap: theme.space.s16 }}>
          <ServerReachabilityRemediationCard onAction={noop} remediation={{ kind: 'tailscale_unreachable', provider: 'tailscale',
            titleKey: 'server.reachabilityRemediation.tailscale.title', bodyKey: 'server.reachabilityRemediation.tailscale.desktopBody',
            actions: [{ id: 'retry', kind: 'retry', labelKey: 'common.retry' }] }} />
          <PublicProfileReview kind="publish" pageUrl="https://example.test/people/maya" period="Last 30 days" sharedFields={[]}
            disclosure={null} endToEndEncrypted indexable={false} confirming={false} onConfirm={noop} onCancel={noop} />
        </View> : null}
      </ListPresentationProvider>
    </View>
  </ScrollView>;
}

function CallTargets() {
  const controller = React.useMemo(() => createCodeIntelligenceController({
    scope: { serverId: 'home', machineId: 'specimen', rootPath: '/repo' }, path: 'src/router.ts', languageId: 'typescript',
    accountLifetime: { scope: { serverId: 'home', accountId: 'specimen' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
    getText: () => 'export function route() {}', openLocation: noop,
    query: async () => ({ status: 'unavailable', reason: 'no_capable_server' }),
    languageServer: {
      sync: async () => ({ status: 'ok', generation: 'specimen', version: 1,
        servers: [{ serverId: 'typescript', label: 'TypeScript', state: 'ready', loading: false, generation: 'specimen' }],
        capabilities: { callHierarchy: true, hover: false, definition: false, references: false, documentSymbol: false,
          diagnostics: 'none', acceptsExternalChanges: false } }),
      watch: (_input, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
      restart: async () => ({ status: 'unavailable', reason: 'no_capable_server' }),
      query: async () => ({ status: 'ok', kind: 'callHierarchy', direction: 'prepare', calls: [],
      items: ['route', 'routeRequest'].map((name, index) => ({ serverId: 'typescript', itemId: name, name, kind: 12,
        path: index === 0 ? 'src/router.ts' : 'src/server/request.ts',
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 28 } },
        selectionRange: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } } })) }),
    },
  }), []);
  React.useEffect(() => () => controller.dispose(), [controller]);
  return <CodeReferencesPanel controller={controller} position={{ line: 0, character: 16 }} supportsCalls
    references={{ rows: [], textMatches: false, partial: false, searching: false, progress: null, onOpen: noop }} />;
}
