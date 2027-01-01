import type { TargetedContributionManifestDeclaration } from '@happier-dev/cli-common/plugins/registration';
import type { PluginUiArtifactDigestV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginUiArtifactsManifestEntryV2 } from '@happier-dev/protocol/plugins/ui';
import type { PluginDeclaredUiEntriesV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import type { PluginProjectedActionReviewPresentation } from '../ui/actionPresentationContract';
import type { PluginActionContributionV2 } from '@happier-dev/protocol/plugins/actions/v2';

/** Declaration facts for cold presentation; never an occurrence or execution grant. */
export type PluginUiDeclaredExecution = Readonly<{
    daemonActions: boolean;
    contributionPoints: boolean;
}>;

export type PluginHostBundledUiTargetedDeclaration = TargetedContributionManifestDeclaration['manifest'] & Readonly<{
    rendererEntriesById?: PluginDeclaredUiEntriesV1;
}>;

export type PluginHostBundledUiDeclaration = Readonly<{
    pluginId: string;
    pluginVersion: string;
    /** Canonical package custody locator from the app dependency inventory. */
    packageName: string;
    displayName: string;
    /** Demand index from the canonical declaration projector; schemas stay lazy. */
    hasMachineProvisioners?: boolean;
    hasDeploymentTargets?: boolean;
    hasMachineRecipes?: boolean;
    /** Declares a setting that other places than the Account can hold. */
    hasLeveledSettings?: boolean;
    /** Authored Check titles for presentation before full declarations load. */
    healthCheckKindTitles?: readonly Readonly<{ id: string; title: string }>[];
    /** Complete placement facts for Actions with a placement, while their declarations stay lazy. */
    actionPlacements?: readonly Pick<PluginActionContributionV2, 'scopes' | 'surfaces' | 'placementBindings'>[];
    /** Authored review presentation while the full declaration stays lazy. */
    actionPresentations?: readonly (Pick<PluginActionContributionV2, 'id'> & PluginProjectedActionReviewPresentation)[];
    entriesById: PluginDeclaredUiEntriesV1;
    /** Validated authored facts retained by the existing bundled declaration producer. */
    normalizedManifest?: PluginPortableReleaseManifestV1;
    /** Discovery-only Account descriptors; never supplied to an invocation. */
    presentationManifest?: PluginPortableReleaseManifestV1;
    /** Exact build-owned declaration, acquired only for this plugin's demand. */
    loadDeclaration?: () => Promise<PluginHostBundledUiDeclaration>;
    /** Exact declarations consumed by each external target. */
    loadTargetedDeclarations?: Readonly<Record<string, () => Promise<PluginHostBundledUiTargetedDeclaration>>>;
    /** Declaration suppliers needed when this plugin's contribution points are opened. */
    targetedPluginIds?: readonly string[];
    /** Exact compiler output, including portable Account activation exports. */
    artifactGraphs?: readonly PluginUiArtifactsManifestEntryV2[];
    /** Static requirements remain known before a Machine publishes its runtime catalog. */
    declaredExecution?: PluginUiDeclaredExecution;
    /** Reader identities compiled from this app's bundled manifest, never daemon writer refs. */
    collectionContracts?: readonly PluginCollectionContractRefV1[];
}>;

/**
 * The immutable app-package projection of one Plugin UI Artifact. Availability
 * remains the owner of selection and currentness. A deferred row retains the
 * App's graph even when its byte assets are delivered separately.
 */
export type BundledPluginUiAppArtifactFile = Readonly<{
    relativePath: string;
    /** Bundler module ID or asset URL. */
    asset: number | string;
}>;

export type BundledPluginUiAppArtifact = Readonly<{
    pluginId: string;
    artifactId: string;
    tier: 'hostedWeb' | 'reactNative';
    digest: PluginUiArtifactDigestV1;
    releaseVersion: string;
    artifactGraph?: PluginUiArtifactsManifestEntryV2;
    /** Content-bearing hosted pages whose executable graph is pinned by this App build. */
    pinToApp?: true;
    files: readonly BundledPluginUiAppArtifactFile[];
}>;

export type BundledPluginUiAppArtifactInventory = readonly BundledPluginUiAppArtifact[];

/** Packaged Resource byte locators; JSON contents remain outside the JavaScript graph. */
export type BundledPluginPackagedResource = Readonly<{
    pluginId: string;
    releaseVersion: string;
    resourceId: string;
    digest: PluginUiArtifactDigestV1;
    asset: BundledPluginUiAppArtifactFile['asset'];
}>;

/** Manifest-declared packaged marks; descriptive app bytes, never execution authority. */
export type BundledPluginBrandMark = Readonly<{
    pluginId: string;
    displayName: string;
    resourceId: string;
    releaseVersion: string;
    digest: PluginUiArtifactDigestV1;
    /** Inline bytes (test fixtures); generated inventory uses `loadBytes` to keep PNGs off JS heap. */
    bytes?: Uint8Array;
    /** Demand-loaded packaged PNG bytes, acquired through the shared Asset reader and verified against `digest`. */
    loadBytes?: () => Promise<Uint8Array>;
    monochrome?: boolean;
    /** How much smaller this mark draws in its box so a solid mark weighs what an open one does (producer-measured). */
    opticalScale?: number;
}>;
