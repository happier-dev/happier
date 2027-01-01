import type { PluginDeclaredUiEntriesV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginActionContributionV2 } from '@happier-dev/protocol/plugins/actions/v2';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import type { PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import type { PluginUiArtifactsManifestEntryV2 } from '@happier-dev/protocol/plugins/ui';

/** Typed boundary for the JavaScript build-owned projector consumed by UI tests. */
export interface BundledPluginUiDeclaration {
  pluginId: string;
  pluginVersion: string;
  packageName: string;
  hasMachineProvisioners?: true;
  hasDeploymentTargets?: true;
  hasMachineRecipes?: true;
  hasLeveledSettings?: true;
  displayName: string;
  normalizedManifest: PluginPortableReleaseManifestV1;
  artifactGraphs: readonly PluginUiArtifactsManifestEntryV2[];
  declaredExecution: { daemonActions: boolean; contributionPoints: boolean };
  entriesById: PluginDeclaredUiEntriesV1;
  collectionContracts: PluginCollectionContractRefV1[];
}

interface ProjectionInput {
  packageName: string;
  packageVersion: string;
  artifactGraphs: readonly PluginUiArtifactsManifestEntryV2[];
}

/** Rejects invalid portable manifests with the corresponding validation issues. */
export declare function projectBundledPluginUiDeclaration(
  input: ProjectionInput & { manifest: unknown },
): Promise<BundledPluginUiDeclaration>;

/** Projects each target’s points, bindings and referenced Actions and renderers. */
export declare function projectBundledPluginUiTargetDeclarations(
  declaration: BundledPluginUiDeclaration,
): {
  targetPluginId: string;
  manifest: Pick<PluginPortableReleaseManifestV1, 'id'> & {
    contributes: Required<Pick<PluginPortableReleaseManifestV1['contributes'],
      'actions' | 'targetedPluginContributions' | 'pluginContributionPoints'>> & {
        ui: Pick<PluginPortableReleaseManifestV1['contributes']['ui'], 'renderers'>;
      };
    rendererEntriesById?: PluginDeclaredUiEntriesV1;
  };
}[];

export declare function projectBundledPluginUiFirstPaintDeclaration(
  declaration: BundledPluginUiDeclaration,
): Promise<Omit<BundledPluginUiDeclaration, 'normalizedManifest' | 'artifactGraphs'> & {
  artifactGraphs?: BundledPluginUiDeclaration['artifactGraphs'];
  presentationManifest: PluginPortableReleaseManifestV1;
  actionPlacements: readonly Pick<PluginActionContributionV2, 'scopes' | 'surfaces' | 'placementBindings'>[];
  healthCheckKindTitles?: readonly Readonly<{ id: string; title: string }>[];
  actionPresentations?: readonly Pick<PluginActionContributionV2,
    'id' | 'title' | 'dangerLevel' | 'inputHints' | 'confirmation' | 'confirmVerb' | 'irreversible'>[];
  targetedPluginIds: string[];
}>;
