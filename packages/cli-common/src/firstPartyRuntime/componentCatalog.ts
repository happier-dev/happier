import {
  getReleaseRingCatalogEntry,
  resolveCliInvokerNameForPublicRing,
  type PublicReleaseRingId,
} from '@happier-dev/release-runtime/releaseRings';

import type { FirstPartyRuntimeKind } from './runtimeKinds.js';
import { CLI_OPTIONAL_NODE_RUNTIME_ENTRYPOINTS } from '../../cliRuntimeSidecars.mjs';

export const FIRST_PARTY_COMPONENT_IDS = [
  'happier-cli',
  'happier-daemon',
  'happier-server',
  'hstack',
  'mutagen-engine',
  'happier-memory-runtime',
  'happier-voice-runtime',
  'happier-difftastic',
  'happier-ripgrep',
  'happier-zellij',
  'happier-cliproxyapi-managed',
  'happier-iroh-native',
] as const;

export type FirstPartyComponentId = (typeof FIRST_PARTY_COMPONENT_IDS)[number];

export interface FirstPartyComponentCatalogEntry {
  id: FirstPartyComponentId;
  runtimeKind: FirstPartyRuntimeKind;
  executableBaseName: string;
  releaseProductName: string;
  rollingReleasePrefix: string;
  installRootName: string;
  retainVersions: number;
  nodeEntrypointRelativePath: string | null;
  binaryRelativePath: string;
  installShims: readonly string[];
  installShimOverrides?: Partial<Record<PublicReleaseRingId, readonly string[]>>;
  prefersManagedNodeFallback: boolean;
}

export interface FirstPartyComponentPublicReleaseVariant {
  channel: PublicReleaseRingId;
  releaseTag: string;
  installRootName: string;
  installShims: readonly string[];
}

const SHARED_VERSION_RETENTION = 2;

export const firstPartyComponentCatalog = {
  'happier-cli': {
    id: 'happier-cli',
    runtimeKind: 'binary',
    executableBaseName: 'happier',
    releaseProductName: 'happier',
    rollingReleasePrefix: 'cli',
    installRootName: 'cli',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: 'package-dist/index.mjs',
    binaryRelativePath: 'happier',
    installShims: ['happier'],
    prefersManagedNodeFallback: false,
  },
  'happier-daemon': {
    id: 'happier-daemon',
    runtimeKind: 'node-runtime-payload',
    executableBaseName: 'happier',
    releaseProductName: 'happier',
    rollingReleasePrefix: 'cli',
    installRootName: 'cli',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: 'package-dist/index.mjs',
    binaryRelativePath: 'happier',
    installShims: ['happier'],
    prefersManagedNodeFallback: true,
  },
  'happier-server': {
    id: 'happier-server',
    runtimeKind: 'binary',
    executableBaseName: 'happier-server',
    releaseProductName: 'happier-server',
    rollingReleasePrefix: 'server',
    installRootName: 'server',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: null,
    binaryRelativePath: 'happier-server',
    installShims: ['happier-server'],
    prefersManagedNodeFallback: false,
  },
  hstack: {
    id: 'hstack',
    runtimeKind: 'binary',
    executableBaseName: 'hstack',
    releaseProductName: 'hstack',
    rollingReleasePrefix: 'stack',
    installRootName: 'stack',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: null,
    binaryRelativePath: 'hstack',
    installShims: ['hstack'],
    prefersManagedNodeFallback: false,
  },
  'happier-memory-runtime': {
    id: 'happier-memory-runtime',
    runtimeKind: 'node-runtime-payload',
    executableBaseName: 'happier-memory-runtime',
    releaseProductName: 'happier-memory-runtime',
    rollingReleasePrefix: 'cli',
    installRootName: 'memory-runtime',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: CLI_OPTIONAL_NODE_RUNTIME_ENTRYPOINTS['happier-memory-runtime'],
    binaryRelativePath: '',
    installShims: [],
    prefersManagedNodeFallback: false,
  },
  'happier-voice-runtime': {
    id: 'happier-voice-runtime',
    runtimeKind: 'node-runtime-payload',
    executableBaseName: 'happier-voice-runtime',
    releaseProductName: 'happier-voice-runtime',
    rollingReleasePrefix: 'cli',
    installRootName: 'voice-runtime',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: CLI_OPTIONAL_NODE_RUNTIME_ENTRYPOINTS['happier-voice-runtime'],
    binaryRelativePath: '',
    installShims: [],
    prefersManagedNodeFallback: false,
  },
  'happier-difftastic': {
    id: 'happier-difftastic',
    runtimeKind: 'binary',
    executableBaseName: 'difft',
    releaseProductName: 'happier-difftastic',
    rollingReleasePrefix: 'cli',
    installRootName: 'difftastic',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: null,
    binaryRelativePath: 'difft',
    installShims: [],
    prefersManagedNodeFallback: false,
  },
  'happier-ripgrep': {
    id: 'happier-ripgrep',
    runtimeKind: 'binary',
    executableBaseName: 'rg',
    releaseProductName: 'happier-ripgrep',
    rollingReleasePrefix: 'cli',
    installRootName: 'ripgrep',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: null,
    binaryRelativePath: 'rg',
    installShims: [],
    prefersManagedNodeFallback: false,
  },
  'happier-zellij': {
    id: 'happier-zellij',
    runtimeKind: 'binary',
    executableBaseName: 'zellij',
    releaseProductName: 'happier-zellij',
    rollingReleasePrefix: 'cli',
    installRootName: 'zellij',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: null,
    binaryRelativePath: 'zellij',
    installShims: [],
    prefersManagedNodeFallback: false,
  },
  'happier-cliproxyapi-managed': {
    id: 'happier-cliproxyapi-managed',
    runtimeKind: 'binary',
    executableBaseName: 'happier-cliproxyapi-managed',
    releaseProductName: 'happier-cliproxyapi-managed',
    rollingReleasePrefix: 'cli',
    installRootName: 'cliproxyapi-managed',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: null,
    binaryRelativePath: 'happier-cliproxyapi-managed',
    installShims: [],
    prefersManagedNodeFallback: false,
  },
  'happier-iroh-native': {
    id: 'happier-iroh-native',
    runtimeKind: 'node-runtime-payload',
    executableBaseName: 'happier-iroh-native',
    releaseProductName: 'happier-iroh-native',
    rollingReleasePrefix: 'cli',
    installRootName: 'iroh-native',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: 'happier-iroh-native-lifecycle.node',
    binaryRelativePath: '',
    installShims: [],
    prefersManagedNodeFallback: false,
  },
  'mutagen-engine': {
    id: 'mutagen-engine',
    runtimeKind: 'binary',
    executableBaseName: 'happier-mutagen',
    releaseProductName: 'happier-mutagen',
    rollingReleasePrefix: 'mutagen',
    installRootName: 'mutagen',
    retainVersions: SHARED_VERSION_RETENTION,
    nodeEntrypointRelativePath: null,
    binaryRelativePath: 'bin/happier-mutagen',
    installShims: [],
    installShimOverrides: { preview: [], publicdev: [] },
    prefersManagedNodeFallback: false,
  },
} as const satisfies Record<FirstPartyComponentId, FirstPartyComponentCatalogEntry>;

export function getFirstPartyComponentCatalogEntry(
  componentId: FirstPartyComponentId,
): FirstPartyComponentCatalogEntry {
  const entry = firstPartyComponentCatalog[componentId];
  if (!entry) {
    throw new Error(`Unknown first-party component: ${String(componentId)}`);
  }
  return entry;
}

export function listFirstPartyComponentCatalogEntries(): readonly FirstPartyComponentCatalogEntry[] {
  return FIRST_PARTY_COMPONENT_IDS.map((componentId) => firstPartyComponentCatalog[componentId]);
}

export function resolveFirstPartyComponentPublicReleaseVariant(params: Readonly<{
  componentId: FirstPartyComponentId;
  channel: PublicReleaseRingId;
}>): FirstPartyComponentPublicReleaseVariant {
  const entry = getFirstPartyComponentCatalogEntry(params.componentId);
  const ring = getReleaseRingCatalogEntry(params.channel);
  const suffix = ring.rollingReleaseSuffix;
  if (!suffix) {
    throw new Error(`Public release ring ${params.channel} does not define a rolling release suffix`);
  }

  const usesCliInvoker = entry.id === 'happier-cli' || entry.id === 'happier-daemon';
  const defaultInstallShims = params.channel === 'stable' || entry.installShims.length === 0
    ? entry.installShims
    : [`${entry.executableBaseName}-${suffix}`];

  return {
    channel: params.channel,
    releaseTag: `${entry.rollingReleasePrefix}-${suffix}`,
    installRootName: params.channel === 'stable' ? entry.installRootName : `${entry.installRootName}-${suffix}`,
    installShims: usesCliInvoker ? [resolveCliInvokerNameForPublicRing(params.channel)] : entry.installShimOverrides?.[params.channel] ?? defaultInstallShims,
  };
}
