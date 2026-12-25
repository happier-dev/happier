import {
  CODEX_ACP_DEP_ID,
  INSTALLABLE_KEYS,
  type InstallableKey,
} from './keys.js';
import { LOCAL_EMBEDDINGS_INSTALLABLE_DESCRIPTOR, LOCAL_VOICE_RUNTIME_INSTALLABLE_DESCRIPTOR, DIFFTASTIC_INSTALLABLE_DESCRIPTOR, MACHINE_TOOL_INSTALLABLE_DESCRIPTORS } from './definitions/optionalRuntimes.js';
import { AZ_BINARY_NAME, AZ_CLI_SETUP_URL, AZ_DEP_ID, AZ_INSTALLABLE_DESCRIPTOR, AZ_INSTALLABLE_KEY } from './definitions/az.js';
import { GH_BINARY_NAME, GH_DEP_ID, GH_DIST_TAG, GH_GITHUB_REPO, GH_INSTALLABLE_DESCRIPTOR, GH_INSTALLABLE_KEY, GH_RUNTIME_INSTALLABLE_POLICY } from './definitions/gh.js';
import { toInstallableCatalogEntry } from './descriptor.js';
import { COMPUTER_CUA_DRIVER_INSTALLABLE_DESCRIPTOR } from './definitions/computerCuaDriver.js';
import { COMPUTER_AGENT_DESKTOP_INSTALLABLE_DESCRIPTOR } from './definitions/computerAgentDesktop.js';
import {
  resolveInstallablesRegistry,
  type InstallableRegistryContribution,
} from './registry.js';

export {
  InstallableAutoUpdateModeSchema,
  InstallableConsentModeSchema,
  InstallableDefaultPolicySchema,
  InstallableDependencyDescriptorSchema,
  toInstallableCatalogEntry,
  type InstallableAutoUpdateMode,
  type InstallableCatalogEntry,
  type InstallableConsentMode,
  type InstallableDefaultPolicy,
  type InstallableDependencyDescriptor,
  type InstallableKind,
} from './descriptor.js';
export {
  FirstPartyRuntimeInstallableSourceSchema,
  GitHubReleaseBinaryInstallableSourceSchema,
  InstallableSourceKindSchema,
  InstallableSourceSchema,
  ManagedPackageInstallableSourceSchema,
  ManagedPypiWheelAssetAutoUpdateModeSchema,
  ManagedPypiWheelAssetInstallConsentSchema,
  ManagedPypiWheelAssetInstallableSourceSchema,
  ManagedPypiWheelAssetPlatformSchema,
  ManualOnlyInstallableSourceSchema,
  VendorRecipeInstallableSourceSchema,
  type InstallableSource,
  type InstallableSourceKind,
  type InstallChecksumStateV1,
} from './sourceKind.js';
export {
  type InstallableContributionOwner,
  type InstallableOwnerProvenance,
  type InstallableRegistryDiagnostic,
  type InstallableRegistryDiagnosticCode,
} from './diagnostic.js';
export {
  CODEX_ACP_DEP_ID,
  AZ_BINARY_NAME,
  AZ_CLI_SETUP_URL,
  AZ_DEP_ID,
  AZ_INSTALLABLE_DESCRIPTOR,
  AZ_INSTALLABLE_KEY,
  GH_BINARY_NAME,
  GH_DEP_ID,
  GH_DIST_TAG,
  GH_GITHUB_REPO,
  GH_INSTALLABLE_DESCRIPTOR,
  GH_INSTALLABLE_KEY,
  GH_RUNTIME_INSTALLABLE_POLICY,
  INSTALLABLE_KEYS,
  type InstallableKey,
};
export {
  resolveInstallablesRegistry,
  type InstallableRegistryContribution,
  type InstallablesRegistry,
  type ResolveInstallablesRegistryInput,
} from './registry.js';
export {
  projectInstallableContribution,
  type InstallableProjectionEntry,
} from './projection.js';
export { LOCAL_EMBEDDINGS_INSTALLABLE_DESCRIPTOR, LOCAL_VOICE_RUNTIME_INSTALLABLE_DESCRIPTOR, DIFFTASTIC_INSTALLABLE_DESCRIPTOR, MACHINE_TOOL_INSTALLABLE_DESCRIPTORS } from './definitions/optionalRuntimes.js';
export { resolveGitHubCliReleaseAsset, type GitHubCliReleaseAsset, type GitHubCliReleaseRuntime } from './definitions/gh.js';
export { COMPUTER_CUA_DRIVER_INSTALLABLE_DESCRIPTOR, COMPUTER_CUA_DRIVER_INSTALLABLE_KEY, COMPUTER_CUA_DRIVER_DEP_ID } from './definitions/computerCuaDriver.js';
export { COMPUTER_AGENT_DESKTOP_INSTALLABLE_DESCRIPTOR, COMPUTER_AGENT_DESKTOP_INSTALLABLE_KEY, COMPUTER_AGENT_DESKTOP_DEP_ID } from './definitions/computerAgentDesktop.js';

export const BUILT_IN_INSTALLABLE_CONTRIBUTIONS = Object.freeze([
  {
    owner: { provenance: 'built_in', ownerId: 'happier.core' },
    descriptor: COMPUTER_AGENT_DESKTOP_INSTALLABLE_DESCRIPTOR,
  },
  {
    owner: { provenance: 'built_in', ownerId: 'happier.core' },
    descriptor: COMPUTER_CUA_DRIVER_INSTALLABLE_DESCRIPTOR,
  },
  {
    owner: { provenance: 'built_in', ownerId: 'happier.core' },
    descriptor: LOCAL_EMBEDDINGS_INSTALLABLE_DESCRIPTOR,
  },
  {
    owner: { provenance: 'built_in', ownerId: 'happier.core' },
    descriptor: LOCAL_VOICE_RUNTIME_INSTALLABLE_DESCRIPTOR,
  },
  ...MACHINE_TOOL_INSTALLABLE_DESCRIPTORS.map((descriptor) => ({
    owner: { provenance: 'built_in' as const, ownerId: 'happier.core' },
    descriptor,
  })),
  {
    owner: {
      provenance: 'built_in',
      ownerId: 'happier.core',
    },
    descriptor: GH_INSTALLABLE_DESCRIPTOR,
  },
  {
    owner: {
      provenance: 'built_in',
      ownerId: 'happier.core',
    },
    descriptor: AZ_INSTALLABLE_DESCRIPTOR,
  },
] satisfies readonly InstallableRegistryContribution[]);

export const BUILT_IN_INSTALLABLES_REGISTRY = resolveInstallablesRegistry({
  builtIns: BUILT_IN_INSTALLABLE_CONTRIBUTIONS,
});

export const INSTALLABLES_CATALOG = Object.freeze(
  BUILT_IN_INSTALLABLES_REGISTRY.descriptors.map((entry) => toInstallableCatalogEntry(entry.descriptor)),
);
