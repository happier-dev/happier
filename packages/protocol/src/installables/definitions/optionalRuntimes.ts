import { InstallableDependencyDescriptorSchema } from '../descriptor.js';
import { INSTALLABLE_KEYS } from '../keys.js';
import type { InstallableSource } from '../sourceKind.js';

function optionalRuntime<Key extends string>(params: Readonly<{
  key: Key;
  componentId: Extract<InstallableSource, { kind: 'first_party_runtime' }>['componentId'];
  name: string;
  description: string;
  command: string;
  iconName: string;
}>) {
  const descriptor = InstallableDependencyDescriptorSchema.parse({
    id: params.key,
    key: params.key,
    kind: 'dep',
    version: '1',
    capabilityId: `dep.${params.key}`,
    display: { name: params.name },
    description: params.description,
    source: { kind: 'first_party_runtime', componentId: params.componentId },
    binary: { commands: [params.command], systemFirst: false, managedFallback: true },
    defaultPolicy: { autoInstallWhenNeeded: true, autoUpdateMode: 'off' },
    consent: { install: 'not_required', update: 'not_required' },
    ui: { iconName: params.iconName },
  });
  return { ...descriptor, key: params.key };
}

export const LOCAL_EMBEDDINGS_INSTALLABLE_DESCRIPTOR = optionalRuntime({
  key: INSTALLABLE_KEYS.LOCAL_EMBEDDINGS,
  componentId: 'happier-memory-runtime',
  name: 'Local ML runtime',
  description: 'On-device embeddings for local memory search. Install ahead of time to use offline.',
  command: 'happier-memory-runtime',
  iconName: 'cpu',
});

export const DIFFTASTIC_INSTALLABLE_DESCRIPTOR = optionalRuntime({
  key: INSTALLABLE_KEYS.DIFFTASTIC,
  componentId: 'happier-difftastic',
  name: 'Difftastic',
  description: 'Syntax-aware diffs. Install ahead of time to use offline.',
  command: 'difft',
  iconName: 'arrows-left-right',
});

export const LOCAL_VOICE_RUNTIME_INSTALLABLE_DESCRIPTOR = optionalRuntime({
  key: INSTALLABLE_KEYS.LOCAL_VOICE_RUNTIME,
  componentId: 'happier-voice-runtime',
  name: 'On-device voice inference',
  description: 'Native on-device speech recognition and synthesis. Install ahead of time to use offline.',
  command: 'happier-voice-runtime',
  iconName: 'microphone',
});

export const MACHINE_TOOL_INSTALLABLE_DESCRIPTORS = [
  DIFFTASTIC_INSTALLABLE_DESCRIPTOR,
  optionalRuntime({
    key: INSTALLABLE_KEYS.IROH_NATIVE,
    componentId: 'happier-iroh-native',
    name: 'Iroh native addon',
    description: 'Direct connections and managed Home certificates. Install ahead of time to use offline.',
    command: 'happier-iroh-native-lifecycle.node',
    iconName: 'network',
  }),
  optionalRuntime({
    key: INSTALLABLE_KEYS.RIPGREP,
    componentId: 'happier-ripgrep',
    name: 'ripgrep',
    description: 'Fast workspace text search. Install ahead of time to use offline.',
    command: 'rg',
    iconName: 'file-search',
  }),
  optionalRuntime({
    key: INSTALLABLE_KEYS.ZELLIJ,
    componentId: 'happier-zellij',
    name: 'Zellij',
    description: 'Persistent terminal attachments. Install ahead of time to use offline.',
    command: 'zellij',
    iconName: 'terminal',
  }),
  optionalRuntime({
    key: INSTALLABLE_KEYS.CLIPROXYAPI_MANAGED,
    componentId: 'happier-cliproxyapi-managed',
    name: 'CLIProxyAPI gateway',
    description: 'Local gateway for managed provider connections. Install ahead of time to use offline.',
    command: 'happier-cliproxyapi-managed',
    iconName: 'network',
  }),
];
