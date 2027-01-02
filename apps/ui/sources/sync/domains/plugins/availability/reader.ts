import type { TargetedContributionManifestDeclaration } from '@happier-dev/cli-common/plugins/registration';
import { compareCodeUnits } from '@/utils/strings/compareCodeUnits';
import { DESIGN_BUILD_SAVE_ACTION_REF_V1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildActionIdsV1';
import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';
import type {
    PackageAssetArchiveDescriptorV1,
    PluginAccountAvailabilityIntentReadResponseV1,
    PluginAccountPluginIntentV1,
    PluginAccountDeclarationBodyV1,
    PluginMachineMaterializationSnapshotV1,
    PluginMachineMaterializationV1,
    PluginMachineMaterializationRefV1,
    PluginPortableReleaseManifestV1,
    PluginReleaseFactsV1,
} from '@happier-dev/protocol/plugins/availability';
import {
    isAdmittedPluginMachineUiArtifactSetV1,
    isExactPluginMachineMaterializationReleaseCorrespondenceV1,
    isPluginUiReleaseSlotCompatibleWithArtifactLinkV1,
    snapshotPluginReleaseFactsV1,
    resolvePluginAccountExecutionSelectionV1, selectPluginAccountReleaseV1,
    createPluginAccountBundledSelectionV1,
    type PluginAccountExecutionSelectionV1,
} from '@happier-dev/protocol/plugins/availability';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { normalizePluginActionInputHintsV2, overlayPluginActionAuthoredInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { derivePluginAccountExecutionArtifactSlots, derivePluginContributionRegistrationRights } from '@happier-dev/protocol/plugins/contributions/catalog';
import { PluginUiArtifactsManifestEntryV2Schema, PLUGIN_UI_HOST_API_VERSION_V1,
    type PluginUiArtifactsManifestEntryV2, type PluginUiArtifactDigestV1 } from '@happier-dev/protocol/plugins/ui';
import { isPluginUiExecutableArtifactHostCompatibleV1 } from '@happier-dev/protocol/plugins/ui/hostApi';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolveConnectedAccountNativeLoginConstraintsV1, type ConnectedAccountAgentDeclarationV1 } from '@happier-dev/protocol/teams';
import { BUNDLED_CONNECTED_ACCOUNT_AGENTS } from '@/sync/domains/connectedServices/bundledAccountNativeLoginConstraints';
import { projectPluginReactNativeArtifactEntryV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import type { PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { PLUGIN_MEDIA_SOURCE_ACTION_ROLES_V1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import { preparePluginContributionPointDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/targeted';
import { forwardPrecomputedDeclarationFields } from '@happier-dev/protocol/plugins/contributions/deferredDeclarationFields';
import { accountClientArtifactBundleId, normalizePluginInstalledUiDeclarations, projectPluginUiInstalledPackage, type PluginUiActionProjection, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { readPluginMachineMaterializations } from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import { preparePluginUiProjectionOrigins } from '@/sync/domains/plugins/ui/projectionOrigins';
import { prepareProjectionPluginIndex, publishProjectionWithInstalledPackages, type PublishedProjectionPluginIndex } from '@/sync/domains/plugins/ui/projectionUnionIndex';
import { projectPluginRegistrySourceDeclarationV1 } from '@happier-dev/protocol/registries';
import { projectPluginSkillDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/skills';
import { projectPluginSubjectKindDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/subjectKinds';
import { projectPluginStoreKindDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/storeKinds';
import { readAutomationEligibleEventContributionV1, type AutomationEligibleEventContributionV1 } from '@happier-dev/protocol/plugins/contributions/events';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { derivePluginReactNativeBundleCacheKey } from '@/components/plugins/reactNative/bundleCache';
import { readActionOutputDiagnostic, withActionFailureCauseDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { logPluginSurfaceDiagnostic } from '@/components/plugins/shared/pluginSurfaceDiagnosticLog';

import {
    areServerAccountScopesEqual,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import type { PluginHostBundledUiDeclaration, PluginHostBundledUiTargetedDeclaration } from './bundledPluginUiArtifactInventory';
import { createPluginAccountAvailabilityInitialReadiness, type PluginAccountAvailabilityInitialFailure } from './initialReadiness';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { replaceAccountUiDeclarationSlice } from './accountUiDeclarationSlice';
import { projectAccountClientEntities } from './accountClientEntities';
export type { PluginHostBundledUiDeclaration } from './bundledPluginUiArtifactInventory';

export type PluginAccountExecutionAdmission = PluginAccountExecutionSelectionV1 | Readonly<{
    kind: 'unavailable';
    code: 'account_availability_not_loaded' | 'account_availability_scope_mismatch' | 'plugin_ui_declaration_pending'
        | PluginAccountAvailabilityInitialFailure['code'];
}> | Readonly<{
    kind: 'unavailable';
    code: 'plugin_account_execution_unavailable';
    /** What the App knew of the plugin no longer counts, and nothing newer has been read. The Account can still have it. */
    withdrawn: true;
}>;

export type PluginAccountAvailabilitySnapshot = Readonly<{
    /** The canonical AccountChange ordering fact for this complete projection. */
    availabilityCursor: number;
    /**
     * Exact responses from the canonical Availability intent-read operation,
     * bound to the requested plugin id. This UI projection does not invent an
     * Artifact state: current Artifact facts are derived from its intent,
     * selected release, and qualified Account-hosted link.
     */
    intentReads: readonly PluginAccountAvailabilityIntentReadProjection[];
    /**
     * Presentation/correspondence evidence for Administration. This inventory
     * does not itself grant execution authority or choose an execution source.
     */
    materializations: readonly PluginMachineMaterializationV1[];
    /** Complete per-machine inventory facts, including exact empty reports. */
    snapshots: readonly PluginMachineMaterializationSnapshotV1[];
    /** False means omitted machines are unknown, rather than uninstalled. */
    inventoryComplete?: boolean;
    /** Exact immutable installed release facts, not enabled selection intent. */
    releases?: readonly PluginReleaseFactsV1[];
}>;

export type PluginAccountInstalledPluginInstallation = Readonly<{
    materialization: PluginMachineMaterializationV1;
    declaration: PluginPortableReleaseManifestV1 | null;
    /** Full discovery facts; first-paint presentation manifests do not prove absent contributors. */
    contributorDeclaration: PluginPortableReleaseManifestV1 | null;
    /** Exact placement facts from the complete manifest or its bundled discovery index. */
    actionPlacements?: PluginHostBundledUiDeclaration['actionPlacements'];
    /** Unavailable source-bound content is settled, but does not prove absent capabilities. */
    declarationState: 'known' | 'preparing' | 'unavailable';
    /** Manifest knowledge alone does not prove projected renderer descriptors. */
    uiDeclarationState: 'known' | 'preparing' | 'unavailable';
    release: PluginReleaseFactsV1 | null;
    execution: PluginAccountAvailabilityReleaseClassificationV1;
    uiModel: PluginUiProjectionModel;
}>;

export type PluginAccountInstalledPluginsAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        completeness: 'complete' | 'incomplete';
        plugins: readonly Readonly<{ pluginId: string; installations: readonly PluginAccountInstalledPluginInstallation[] }>[];
    }>
    | Extract<PluginMachineMaterializationAdmission, { kind: 'unavailable' }>;

export type PluginAccountAvailabilityIntentReadProjection = Readonly<{
    pluginId: string;
    response: PluginAccountAvailabilityIntentReadResponseV1;
}>;

export type PluginAccountAvailabilityArtifactSlot = Readonly<{
    pluginId: string;
    contributionId: string;
    tier: 'declarative' | 'hostedWeb' | 'reactNative';
    platform: 'web' | 'ios' | 'android';
}>;

/** Immutable release-selected bytes facts, independent of any source link. */
export type PluginAccountAvailabilitySelectedArtifactFact = PluginAccountAvailabilityArtifactSlot & Readonly<{
    artifactId: string;
    digest: PluginUiArtifactDigestV1;
    hostUiApiRange: string;
    releaseVersion: string;
}>;

/** Source-local Account-hosted link provenance; never a selected-byte identity. */
export type PluginAccountAvailabilityArtifactSourceFact =
    | Readonly<{
        accountArtifactId?: never;
    }>
    | Readonly<{
        accountArtifactId: string;
    }>;

export type PluginAccountAvailabilityArtifactFact = PluginAccountAvailabilitySelectedArtifactFact
    & PluginAccountAvailabilityArtifactSourceFact;

/**
 * Exact non-portable Artifact selected by an admitted daemon projection.
 * Account disable and portable release intent retain precedence; the source
 * supplies its own occurrence currentness, never Account authority.
 */
export type PluginDaemonProjectionArtifactSelection = Readonly<{
    occurrenceId: string;
    artifact: PluginAccountAvailabilityArtifactFact;
    isCurrent: () => boolean;
}>;

/**
 * Availability's Account-release correspondence for one machine report. The
 * immutable Account release is the only content owner; the report carries its
 * exact producer-bound facts, while Administration remains the only owner of
 * exact-machine selection and local reachability.
 */
export type PluginAccountAvailabilityReleaseClassificationV1 = Readonly<{
    /**
     * Exact producer identity retained beside release validation. Consumers
     * must carry this through selection; they must not reconstruct it from a
     * machine id or a plugin id after the fact.
     */
    serverIdentityId: string;
    materializationRef: PluginMachineMaterializationRefV1;
    releaseContent: 'matched' | 'conflict' | 'unknown';
    /** An explicit Account release choice the UI can offer without admitting execution. */
    accountReleaseChoice?: 'initial' | 'newer';
    validation:
        | Readonly<{ kind: 'admitted' }>
        | Readonly<{
            kind: 'rejected';
            reason: 'disabled' | 'plugin_mismatch' | 'release_unavailable' | 'non_portable';
        }>;
}>;

/**
 * An Account Action's form is the one the daemon projects for its own Actions
 * (`apps/cli/.../normalize/actionInput.ts`): fields completed from the input
 * schema, with the author's localized fields kept for the presenting host.
 */
function projectAccountActionInputHints(action: Readonly<{
    inputHints?: Parameters<typeof normalizePluginActionInputHintsV2>[0];
    inputSchema?: Parameters<typeof normalizePluginActionInputHintsV2>[1];
}>): Readonly<{ inputHints?: ReturnType<typeof overlayPluginActionAuthoredInputHintsV2> }> {
    const completed = normalizePluginActionInputHintsV2(action.inputHints, action.inputSchema);
    return completed ? { inputHints: overlayPluginActionAuthoredInputHintsV2(completed, action.inputHints) } : {};
}

export function projectPluginAccountAvailabilityMaterializationIdentity(
    materialization: PluginMachineMaterializationV1,
): Pick<
    PluginAccountAvailabilityReleaseClassificationV1,
    'serverIdentityId' | 'materializationRef'
> {
    return Object.freeze({
        serverIdentityId: materialization.serverIdentityId,
        materializationRef: Object.freeze({
            machineId: materialization.machineId,
            materializationId: materialization.materializationId,
            pluginId: materialization.pluginId,
        }),
    });
}

export type PluginMachineMaterializationAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        /** Existing Account projection truth consumed by Administration. */
        intentReads: readonly PluginAccountAvailabilityIntentReadProjection[];
        materializations: readonly PluginMachineMaterializationV1[];
        snapshots: readonly PluginMachineMaterializationSnapshotV1[];
    }>
    | Readonly<{
        kind: 'unavailable';
        code: 'account_availability_not_loaded' | 'account_availability_scope_mismatch';
    }>;

export type PluginAccountAvailabilityArtifactAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        artifact: PluginAccountAvailabilityArtifactFact;
        /** One Machine chose this version; neither the Account's release nor the App itself did. */
        suppliedByMachine?: true;
    }>
    | Readonly<{
        kind: 'unavailable';
        code:
            | 'account_availability_not_loaded'
            | PluginAccountAvailabilityInitialFailure['code']
            | 'account_availability_scope_mismatch'
            | 'artifact_not_current'
            | 'artifact_slot_ambiguous';
    }>;

/** The Protocol-owned declared release slot, snapshotted by this projection. */
export type PluginAccountAvailabilityReleaseUiSlot =
    NonNullable<PluginAccountAvailabilityIntentReadResponseV1['release']>['uiSlots'][number];

/**
 * The exact immutable coordinates one present client may publish for. The
 * declared slot carries its portable compatibility so the publisher compares
 * the host's own adoption facts against it instead of restating them.
 */
export type PluginAccountAvailabilityHostedPublicationTarget = Readonly<{
    release: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['release']>['ref'];
    slot: PluginAccountAvailabilityReleaseUiSlot;
}>;

export type PluginAccountAvailabilityHostedPublicationAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        target: PluginAccountAvailabilityHostedPublicationTarget;
    }>
    | Readonly<{
        kind: 'unavailable';
        code:
            | 'account_availability_not_loaded'
            | 'account_availability_scope_mismatch'
            | 'artifact_not_current'
            | 'artifact_slot_ambiguous'
            | 'artifact_hosting_not_admitted'
            | 'artifact_already_hosted';
    }>;

export type PluginAccountAvailabilityHostedPackageAssetPublicationAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        target: Readonly<{
            release: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['release']>['ref'];
            normalizedManifest: PluginPortableReleaseManifestV1;
            descriptor: PackageAssetArchiveDescriptorV1;
        }>;
    }>
    | Extract<PluginAccountAvailabilityHostedPublicationAdmission, { kind: 'unavailable' }>;

/**
 * Immutable package-asset facts selected by the current Account release. This
 * carries no Artifact id, transport, cache location, or daemon authority.
 */
export type PluginAccountAvailabilityPackageAssetFact = Readonly<{
    pluginId: string;
    releaseVersion: string;
    descriptor: PluginAccountAvailabilityPackageAssetDescriptor;
}>;

/**
 * The projection retains a deep immutable snapshot of Protocol-owned release
 * facts. It is not another descriptor grammar or byte/cache owner.
 */
export type PluginAccountAvailabilityPackageAssetDescriptor = Readonly<{
    archiveDigestSha256: PackageAssetArchiveDescriptorV1['archiveDigestSha256'];
    resources: readonly Readonly<PackageAssetArchiveDescriptorV1['resources'][number]>[];
}>;

export type PluginAccountAvailabilityPackageAssetAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        packageAsset: PluginAccountAvailabilityPackageAssetFact;
    }>
    | Readonly<{
        kind: 'unavailable';
        code:
            | 'account_availability_not_loaded'
            | 'account_availability_scope_mismatch'
            | 'artifact_not_current'
            | 'artifact_slot_ambiguous';
    }>;

/**
 * Availability admits an immutable contract reference only. The persisted
 * normalized contract remains Data-owned and is read through the authenticated
 * Data route after this projection has selected the ref.
 */
export type PluginAccountAvailabilityCollectionContractAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        ref: PluginCollectionContractRefV1;
        sharedRowDestination?: string;
    }>
    | Readonly<{
        kind: 'unavailable';
        code:
            | 'account_availability_not_loaded'
            | 'account_availability_scope_mismatch'
            | 'artifact_not_current'
            | 'artifact_slot_ambiguous'
            | 'collection_not_current'
            | 'collection_slot_ambiguous';
    }>;

/**
 * An opaque current-release fact for renderer admission. It answers only
 * whether the enabled release admits direct Account Data through an exact
 * Collection contract or required Account-KV access; callers receive neither
 * declarations nor mutation authority. Exact contract selection and CAS
 * remain with the Data owner.
 */
export type PluginAccountAvailabilityDataCapabilityAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
    }>
    | Readonly<{
        kind: 'unavailable';
        code:
            | 'account_availability_not_loaded'
            | 'account_availability_scope_mismatch'
            | 'artifact_not_current'
            | 'artifact_slot_ambiguous'
            | 'account_data_not_current';
    }>;

/**
 * Current admission for the Account KV operation surface. A selected release
 * admits KV only through its explicit required `storage.account` declaration
 * (its Collection contracts do not satisfy it); a release-less daemon claim
 * admits the claiming plugin's own KV.
 */
export type PluginAccountAvailabilityAccountKvAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
    }>
    | Readonly<{
        kind: 'unavailable';
        code:
            | 'account_availability_not_loaded'
            | 'account_availability_scope_mismatch'
            | 'artifact_not_current'
            | 'artifact_slot_ambiguous'
            | 'account_kv_not_current';
    }>;

/**
 * The normalized release declaration can admit Account Settings recovery even
 * while activation is disabled. It neither re-enables a plugin nor conveys a
 * daemon projection, machine selection, or execution capability.
 */
export type PluginAccountAvailabilitySettingsDeclarationAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        declaration: PluginPortableReleaseManifestV1;
    }>
    | Readonly<{
        kind: 'unavailable';
        code:
            | 'account_availability_not_loaded'
            | 'account_availability_scope_mismatch'
            | 'artifact_not_current'
            | 'artifact_slot_ambiguous';
    }>;

/**
 * The exact present-user Account intent/release pairing consumed by a release
 * selection CAS. It deliberately remains available while `intent.enabled` is
 * false: selection needs its optimistic revision and current source contract,
 * whereas ordinary renderer/Data admission remains enabled-only.
 */
export type PluginAccountAvailabilityReleaseSelectionAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        intent: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['intent']>;
        release: Readonly<{
            ref: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['release']>['ref'];
            normalizedManifest: PluginPortableReleaseManifestV1;
        }>;
    }>
    | Readonly<{
        kind: 'unavailable';
        code:
            | 'account_availability_not_loaded'
            | 'account_availability_scope_mismatch'
            | 'artifact_not_current'
            | 'artifact_slot_ambiguous';
    }>;

export type PluginAccountAvailabilityHostedArtifactAdministrationAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        hostingCapability: PluginAccountAvailabilityIntentReadResponseV1['hostingCapability'];
        intent: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['intent']>;
        release: Readonly<{
            ref: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['release']>['ref'];
            uiSlots: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['release']>['uiSlots'];
            packageAssetArchive: PackageAssetArchiveDescriptorV1;
        }>;
        uiArtifacts: PluginAccountAvailabilityIntentReadResponseV1['uiArtifacts'];
        packageAssets: PluginAccountAvailabilityIntentReadResponseV1['packageAssets'];
    }>
    | Readonly<{
        kind: 'unavailable';
        code: 'account_availability_not_loaded' | 'account_availability_scope_mismatch' | 'artifact_not_current' | 'artifact_slot_ambiguous';
    }>;

export type ExactPluginMaterializations = Readonly<{
    rows: readonly PluginMachineMaterializationV1[];
    inventoryComplete: boolean;
}>;

export type PluginAccountAvailabilityReader = Readonly<{
    /** Opaque current publication identity, scoped to this reader's Account. */
    getObservationSnapshot: (pluginId?: string) => object | null;
    /** Exact supplier slots for a renderer demand, held for the current plugin observation. */
    readExactMaterializations: (pluginId: string, signal: AbortSignal) => Promise<readonly PluginMachineMaterializationV1[]>;
    /** Stable descriptive UI inputs; invocation authority remains a live read below. */
    readUiProjectionInputs: () => PluginAccountUiProjectionInputs | null;
    /** Account custody projects into the existing executable registration owner. */
    readAccountUiProjection: () => PluginUiProjectionModel | null;
    /** Current intent. Null is known absence and undefined means the projection cannot answer. */
    readCurrentAccountIntent: (pluginId: string) => PluginAccountPluginIntentV1 | null | undefined;
    /** Desired Account enablement. Null is not loaded or incomplete. */
    readCurrentAccountEnablement: (pluginId: string) => boolean | null;
    /** Installation enablement for an addressed Machine, or the complete census for automatic selection. */
    readCurrentMachineEnablement: (
        pluginId: string,
        target: Pick<PluginMachineMaterializationV1, 'serverIdentityId' | 'machineId'> | null,
    ) => boolean | null;
    readCurrentAccountExecution: (pluginId: string) => PluginAccountExecutionAdmission;
    /** The same Account-selected Event declaration consumed by trigger admission. */
    readCurrentAutomationEventContribution: (input: Readonly<{
        pluginId: string; version: string; eventLocalId: string; sourceContractVersion?: number;
        machineId?: string; machineInstallationId?: string;
    }>) => AutomationEligibleEventContributionV1 | null;
    /** Demand the exact plugin's Machine bodies through the canonical Availability loader. */
    ensureAutomationEventDeclarations: (input: Readonly<{ pluginId: string; machineId: string }>) => Promise<void>;
    /** Acquires immutable code facts, then re-reads current Account admission. */
    ensureCurrentAccountExecution: (pluginId: string) => Promise<PluginAccountExecutionAdmission>;
    /** Exact target plus its declared suppliers; never a whole-inventory load. */
    ensureAccountTargetDeclarations: (pluginId: string, options?: Readonly<{ targetedOnly: true }>) => Promise<void>;
    readCurrentAccountTargetedDeclarations: (targetPluginId: string) => readonly TargetedContributionManifestDeclaration[];
    /** Current bundled presentation custody and entries for a mount inside this target. */
    readCurrentAccountTargetedRendererSupplier: (targetPluginId: string, pluginId: string) => Readonly<{
        custodyId: string;
        sourceCustody: Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>['sourceCustody'];
        rendererEntriesById: NonNullable<PluginHostBundledUiTargetedDeclaration['rendererEntriesById']>;
    }> | null;
    /** Current enabled declarations, including descriptive Machine-placed sources. */
    readCurrentAccountExecutionDeclarations: () => readonly Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>[];
    /** Candidate plugin ids for a contribution family from the current index, without loading lazy bundles. */
    readCurrentAccountExecutionCandidatePluginIds?: (selection: Readonly<{ family: DeclarationDemandFamily }>) =>
        Readonly<{ kind: 'available'; pluginIds: readonly string[] }>
        | Extract<PluginAccountExecutionAdmission, { kind: 'unavailable' }>;
    /** Demand-load exact bundled declarations for an opened contribution family. */
    ensureCurrentAccountExecutionDeclarations: (selection: Readonly<{ family: DeclarationDemandFamily }>) => Promise<
        Readonly<{ kind: 'available'; declarations: readonly Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>[] }>
        | Extract<PluginAccountExecutionAdmission, { kind: 'unavailable' }>>;
    /**
     * Current expected Artifact identity only. This is intentionally not a
     * byte-source selector: URLs, cache state, source priority, and transport
     * remain private to the Artifact adoption/cache owner.
     * An exact installed origin can admit its census release when the Account
     * explicitly has no selection; it never selects a global release.
     */
    readCurrentArtifact: (
        slot: PluginAccountAvailabilityArtifactSlot,
        executionOrigin?: PluginMachineExecutionOriginV1 | null,
        daemonProjectionSelection?: PluginDaemonProjectionArtifactSelection,
    ) => PluginAccountAvailabilityArtifactAdmission;
    /**
     * Admits one exact declared slot for present-client Account-hosted
     * publication. It is available only while the operator capability, the
     * Account opt-in, and the current release admit hosting and no exact
     * qualified link exists yet. It grants no byte source and no transport.
     */
    readCurrentHostedPublicationTarget: (
        slot: PluginAccountAvailabilityArtifactSlot,
    ) => PluginAccountAvailabilityHostedPublicationAdmission;
    /** Same hosting intent, for the selected release's declared packaged assets. */
    readCurrentHostedPackageAssetPublicationTarget: (input: Readonly<{
        pluginId: string;
    }>) => PluginAccountAvailabilityHostedPackageAssetPublicationAdmission;
    /**
     * Current immutable package-asset declaration for one enabled release.
     * Stored-envelope access remains with the protected Account source.
     */
    readCurrentPackageAsset: (input: Readonly<{
        pluginId: string;
    }>) => PluginAccountAvailabilityPackageAssetAdmission;
    /**
     * Current release admission for one collection's immutable Data ref. This
     * reader never carries the reconstructed normalized contract or chooses a
     * Data transport.
     */
    readCurrentCollectionContract: (input: Readonly<{
        pluginId: string;
        collectionId: string;
        /** Exact retained ref requested by an already-mounted release. */
        ref?: PluginCollectionContractRefV1;
    }>) => PluginAccountAvailabilityCollectionContractAdmission;
    /**
     * Current enabled-release capability for direct Account Data UI. This is
     * intentionally an opaque presence fact, not a reconstructed declaration,
     * contract inventory, or mutation authorization.
     */
    readCurrentAccountDataCapability: (input: Readonly<{
        pluginId: string;
    }>) => PluginAccountAvailabilityDataCapabilityAdmission;
    /**
     * Current enabled-release admission for Account KV operations. This is
     * re-read for every operation and conveys no Collection authority.
     */
    readCurrentAccountKvCapability: (input: Readonly<{
        pluginId: string;
    }>) => PluginAccountAvailabilityAccountKvAdmission;
    /**
     * Reads the current normalized release declaration for Account-only
     * Settings recovery. Activation remains a separate daemon concern.
     */
    readCurrentSettingsDeclaration: (input: Readonly<{
        pluginId: string;
    }>) => PluginAccountAvailabilitySettingsDeclarationAdmission;
    /**
     * Admits the exact current source intent/release for a present-user
     * Account release-selection CAS. It is not Artifact admission and grants
     * neither a byte source nor a Data read/write capability.
     */
    readCurrentReleaseSelection: (input: Readonly<{
        pluginId: string;
    }>) => PluginAccountAvailabilityReleaseSelectionAdmission;
    /** Current exact facts for the existing plugin-detail hosted Artifact controller. */
    readCurrentHostedArtifactAdministration: (input: Readonly<{
        pluginId: string;
    }>) => PluginAccountAvailabilityHostedArtifactAdministrationAdmission;
    /**
     * Validates immutable Account release facts against a materialization's
     * explicit correspondence/status. It cannot select a machine or infer
     * transport/source authority.
     */
    classifyRelease: (
        materialization: PluginMachineMaterializationV1,
    ) => PluginAccountAvailabilityReleaseClassificationV1;
    readMaterializations: (pluginId?: string) => PluginMachineMaterializationAdmission;
    /** Descriptive installation census, independent of enabled Account intent. */
    readInstalledPlugins: () => PluginAccountInstalledPluginsAdmission;
    /**
     * A lifecycle signal only. Consumers re-read through this owner; they
     * never receive a raw snapshot or a second currentness owner.
     * A plugin key selects its facts and targeted contributors, omitting clocks.
     */
    subscribe: (listener: () => void, pluginId?: string) => () => void;
}>;

/** Cursor-free declaration inputs. Observation time is not a declaration revision. */
export type PluginAccountUiProjectionInputs = Readonly<{
    /** Exact results are usable, while a general discovery consumer still owes a census. */
    namedInventoryOnly?: true;
    /** Failed initial acquisition is unknown, not a confirmed empty inventory. */
    unavailableReasonCode?: PluginAccountAvailabilityInitialFailure['code'];
    materializations: readonly PluginMachineMaterializationV1[];
    installedPlugins: Extract<PluginAccountInstalledPluginsAdmission, { kind: 'available' }>['plugins'] | undefined;
    /** Machines with a Home inventory report, including reports with no installations. */
    reportedMachines?: readonly Pick<PluginMachineMaterializationSnapshotV1, 'serverIdentityId' | 'machineId'>[];
    accountUiProjection: PluginUiProjectionModel | null;
}>;

export type PluginAccountAvailabilityReaderStore = Readonly<{
    /** Publish a terminal initial read failure, retaining any confirmed same-Account facts. */
    fail: (failure: PluginAccountAvailabilityInitialFailure) => void;
    replace: (input: Readonly<{
        scope: ServerAccountScope;
        snapshot: PluginAccountAvailabilitySnapshot;
        failedPluginIds?: readonly string[];
        intentCensusIncomplete?: boolean;
        initialFailure?: PluginAccountAvailabilityInitialFailure;
        /**
         * The snapshot is a complete row-level read of only these plugins
         * (every current Account Machine, filtered to them). It replaces their
         * rows and keeps every other plugin's last-known facts.
         */
        pluginIds?: readonly string[];
    }>) => PluginAccountAvailabilityStoredProjection | null;
    clear: () => PluginAccountAvailabilityStoredProjection | null;
    /**
     * Explicit withdrawal (local disable/uninstall/revoke): removes the named
     * plugins' release facts so their mounted authority retires immediately.
     * A failed refresh is not withdrawal; it only flags the plugin stale.
     */
    retire: (pluginIds: readonly string[]) => void;
    /** Stable immutable snapshot for the projection owner's React subscription. */
    getSnapshot: () => PluginAccountAvailabilityStoredProjection | null;
    /** Stable opaque observation slices, prepared before publication notification. */
    getObservationSnapshot: (pluginId?: string) => object | null;
    subscribe: (listener: () => void) => () => void;
    /**
     * Binds a caller to one Account/realm without disclosing that scope to a
     * renderer. If this store moves to another Account, the retained reader is
     * typed unavailable instead of reading the new Account's projection.
     */
    bind: (scope: ServerAccountScope) => PluginAccountAvailabilityReader;
}>;

/**
 * The immutable projection exposed only to its lifecycle/React owner. Readers
 * still expose facts, not raw Availability snapshots, to their consumers.
 */
export type PluginAccountAvailabilityStoredProjection = Readonly<{
    scope: ServerAccountScope;
    snapshot: PluginAccountAvailabilitySnapshot;
    /** No complete intent census has yet established omitted plugin identities. */
    intentCensusIncomplete?: boolean;
    namedInventoryOnly?: true;
    /**
     * Plugins whose last refresh failed. Their last-confirmed facts remain
     * readable and current (AVD-07); this is refresh status only.
     */
    stalePluginIds: readonly string[];
    retiredPluginIds?: readonly string[];
}>;

type AvailabilityProjectionState = PluginAccountAvailabilityStoredProjection & Readonly<{
    materializationsByIdentity: ReadonlyMap<string, readonly PluginMachineMaterializationV1[]>;
    intentReadsByPluginId: ReadonlyMap<string, readonly PluginAccountAvailabilityIntentReadProjection[]>;
    releasesByPluginId: ReadonlyMap<string, readonly PluginReleaseFactsV1[]>;
    bundledUiByPluginId: ReadonlyMap<string, readonly PreparedBundledUiDeclaration[]>;
}>;

function materializationLookupKey(input: Pick<PluginMachineMaterializationV1,
    'pluginId' | 'serverIdentityId' | 'machineId' | 'materializationId'>): string {
    return JSON.stringify([input.pluginId, input.serverIdentityId, input.machineId, input.materializationId]);
}

function indexMaterializations(snapshot: PluginAccountAvailabilitySnapshot): AvailabilityProjectionState['materializationsByIdentity'] {
    return indexAvailabilityRows(snapshot.materializations, materializationLookupKey);
}

function indexAvailabilityRows<T>(rows: readonly T[], keyOf: (row: T) => string): ReadonlyMap<string, readonly T[]> {
    const indexed = new Map<string, T[]>();
    for (const row of rows) {
        const key = keyOf(row);
        const values = indexed.get(key);
        if (values) values.push(row);
        else indexed.set(key, [row]);
    }
    for (const values of indexed.values()) Object.freeze(values);
    return indexed;
}

/**
 * Protocol response types retain mutable-array annotations even though this
 * reader owns an immutable in-memory snapshot. Freeze in place and preserve
 * that external structural type instead of leaking a second readonly model.
 */
function freezeAvailabilitySnapshotValue<T extends object>(value: T): T {
    Object.freeze(value);
    return value;
}

function cloneMaterialization(
    materialization: PluginMachineMaterializationV1,
    previous: PluginMachineMaterializationV1 | undefined,
    declarations: Readonly<{
        manifests: Map<PluginPortableReleaseManifestV1, PluginPortableReleaseManifestV1>;
        uiEntries: Map<NonNullable<PluginMachineMaterializationV1['declaredUiEntries']>, NonNullable<PluginMachineMaterializationV1['declaredUiEntries']>>;
        uiArtifactSets: Map<PluginMachineMaterializationV1['uiArtifacts'], PluginMachineMaterializationV1['uiArtifacts']>;
    }>,
): PluginMachineMaterializationV1 {
    if (previous) {
        if (previous === materialization) return previous;
        if (sameMaterializationRowUnclocked(previous, materialization)) {
            if (previous.observedAt === materialization.observedAt) return previous;
            return freezeAvailabilitySnapshotValue({ ...previous, observedAt: materialization.observedAt });
        }
        if (previous.observedAt === materialization.observedAt && retainIfEqual(previous, materialization) === previous) return previous;
    }
    // A decoded list is admitted once, immutable and shared by every Machine row
    // that reported it: retain it once per replacement, never copy it per row.
    const admittedUiArtifacts = isAdmittedPluginMachineUiArtifactSetV1(materialization.uiArtifacts)
        ? declarations.uiArtifactSets.get(materialization.uiArtifacts) ?? declarations.uiArtifactSets.set(materialization.uiArtifacts,
            retainIfEqual(previous?.uiArtifacts, materialization.uiArtifacts)).get(materialization.uiArtifacts)!
        : undefined;
    const manifest = materialization.declaredManifest;
    const uiEntries = materialization.declaredUiEntries;
    if (manifest && !declarations.manifests.has(manifest)) declarations.manifests.set(manifest,
        retainIfEqual(previous?.declaredManifest,
            snapshotDeepDeclaration(manifest)));
    if (uiEntries && !declarations.uiEntries.has(uiEntries)) declarations.uiEntries.set(uiEntries,
        retainIfEqual(previous?.declaredUiEntries,
            snapshotDeepDeclaration(uiEntries)));
    return freezeAvailabilitySnapshotValue({
        ...materialization,
        ...(manifest ? {
            declaredManifest: declarations.manifests.get(manifest)!,
        } : {}),
        ...(uiEntries ? {
            declaredUiEntries: declarations.uiEntries.get(uiEntries)!,
        } : {}),
        uiArtifacts: admittedUiArtifacts ?? (materialization.uiArtifacts === previous?.uiArtifacts ? materialization.uiArtifacts
            : retainIfEqual(previous?.uiArtifacts, freezeAvailabilitySnapshotValue(materialization.uiArtifacts.map((artifact) => (
                freezeAvailabilitySnapshotValue({ ...artifact })
            ))))),
    });
}

/** HTTP admission owns validation; publication only detaches and freezes its typed JSON. */
function snapshotDeepDeclaration<T>(value: T): T {
    if (Array.isArray(value)) return Object.freeze(value.map(child => snapshotDeepDeclaration(child))) as T;
    if (value && typeof value === 'object') return Object.freeze(Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, snapshotDeepDeclaration(child)]),
    )) as T;
    return value;
}

/** Build-owned bundled graphs already have detached ownership; preserve their identity without reading deferred getters. */
function freezeDeepDeclaration<T>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i += 1) freezeDeepDeclaration(value[i]);
        } else {
            const keys = Object.keys(value);
            for (let i = 0; i < keys.length; i += 1) {
                const descriptor = Object.getOwnPropertyDescriptor(value, keys[i]!);
                if (descriptor && descriptor.get === undefined) {
                    freezeDeepDeclaration(descriptor.value);
                }
            }
        }
        Object.freeze(value);
    }
    return value;
}

function snapshotIntentReadResponse(
    response: PluginAccountAvailabilityIntentReadResponseV1,
): PluginAccountAvailabilityIntentReadResponseV1 {
    const intent = response.intent
        ? freezeAvailabilitySnapshotValue({
            ...response.intent,
            writableCollections: freezeAvailabilitySnapshotValue(response.intent.writableCollections.map((collection) => (
                freezeAvailabilitySnapshotValue({ ...collection })
            ))),
        })
        : null;
    return freezeAvailabilitySnapshotValue({
        availabilityCursor: response.availabilityCursor,
        hostingCapability: freezeAvailabilitySnapshotValue({ ...response.hostingCapability }),
        intent,
        // Protocol owns the complete immutable release-fact representation.
        // The reader snapshots its remaining projection facts here instead of
        // recreating that normalizer in the UI layer.
        release: response.release ? snapshotPluginReleaseFactsV1(response.release) : null,
        // Declarations are identities here; bodies live in the store's digest-keyed body set.
        ...(response.currentDeclaration === undefined ? {} : {
            currentDeclaration: response.currentDeclaration === null ? null : freezeAvailabilitySnapshotValue({
                declarationDigestSha256: response.currentDeclaration.declarationDigestSha256,
            }),
        }),
        ...(response.machineDeclarations === undefined ? {} : {
            machineDeclarations: freezeAvailabilitySnapshotValue(response.machineDeclarations.map(entry =>
                freezeAvailabilitySnapshotValue({ machineId: entry.machineId, machineInstallationId: entry.machineInstallationId,
                    declaration: freezeAvailabilitySnapshotValue({ declarationDigestSha256: entry.declaration.declarationDigestSha256 }) }))),
        }),
        packageAssets: freezeAvailabilitySnapshotValue(response.packageAssets.map((artifact) => (
            freezeAvailabilitySnapshotValue({
                ...artifact,
                release: freezeAvailabilitySnapshotValue({ ...artifact.release }),
                descriptor: clonePackageAssetDescriptor(artifact.descriptor),
            })
        ))),
        uiArtifacts: freezeAvailabilitySnapshotValue(response.uiArtifacts.map((artifact) => (
            freezeAvailabilitySnapshotValue({
                ...artifact,
                release: freezeAvailabilitySnapshotValue({ ...artifact.release }),
            })
        ))),
    });
}

function cloneSelectionIntent(
    intent: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['intent']>,
): NonNullable<PluginAccountAvailabilityIntentReadResponseV1['intent']> {
    return freezeAvailabilitySnapshotValue({
        ...intent,
        writableCollections: freezeAvailabilitySnapshotValue(intent.writableCollections.map((collection) => (
            freezeAvailabilitySnapshotValue({ ...collection })
        ))),
    });
}

function snapshotPluginAccountAvailabilitySnapshot(
    snapshot: PluginAccountAvailabilitySnapshot,
    previous?: PluginAccountAvailabilitySnapshot,
): PluginAccountAvailabilitySnapshot {
    const previousMaterializations = new Map(previous?.materializations.map(row => [materializationLookupKey(row), row] as const));
    const previousIntents = new Map(previous?.intentReads.map(row => [row.pluginId, row] as const));
    // HTTP admission has validated each declaration. Share its detached,
    // immutable snapshot across inventory views and Machine rows.
    // These maps live only for this replacement; they retain no retired roots.
    const manifests = new Map<PluginPortableReleaseManifestV1, PluginPortableReleaseManifestV1>();
    const uiEntries = new Map<NonNullable<PluginMachineMaterializationV1['declaredUiEntries']>, NonNullable<PluginMachineMaterializationV1['declaredUiEntries']>>();
    for (const row of previous?.materializations ?? []) {
        if (row.declaredManifest) manifests.set(row.declaredManifest, row.declaredManifest);
        if (row.declaredUiEntries) uiEntries.set(row.declaredUiEntries, row.declaredUiEntries);
    }
    // The flat census and per-Machine views can carry the same ingress row.
    // Admit it once, then carry that owned value into both projections.
    const admittedRows = new Map<PluginMachineMaterializationV1, PluginMachineMaterializationV1>();
    const uiArtifactSets = new Map<PluginMachineMaterializationV1['uiArtifacts'], PluginMachineMaterializationV1['uiArtifacts']>();
    const clone = (row: PluginMachineMaterializationV1) => {
        const admitted = admittedRows.get(row);
        if (admitted) return admitted;
        const owned = cloneMaterialization(row, previousMaterializations.get(materializationLookupKey(row)), { manifests, uiEntries, uiArtifactSets });
        admittedRows.set(row, owned);
        return owned;
    };
    return freezeAvailabilitySnapshotValue({
        availabilityCursor: snapshot.availabilityCursor,
        inventoryComplete: snapshot.inventoryComplete !== false,
        releases: Object.freeze((snapshot.releases ?? []).map((release, index) => {
            const held = previous?.releases?.[index];
            return held && retainIfEqual(held, release) === held ? held : snapshotPluginReleaseFactsV1(release);
        })),
        intentReads: freezeAvailabilitySnapshotValue(snapshot.intentReads.map((projection) => {
            const held = previousIntents.get(projection.pluginId);
            if (held) {
                if (held === projection) return held;
                if (sameUnstampedIntentReadRow(held, projection)) {
                    if (held.response.availabilityCursor === projection.response.availabilityCursor) return held;
                    return freezeAvailabilitySnapshotValue({
                        pluginId: held.pluginId,
                        response: freezeAvailabilitySnapshotValue({
                            ...held.response,
                            availabilityCursor: projection.response.availabilityCursor,
                        }),
                    });
                }
                if (held.response.availabilityCursor === projection.response.availabilityCursor
                    && retainIfEqual(held, projection) === held) return held;
            }
            return freezeAvailabilitySnapshotValue({
                pluginId: projection.pluginId,
                response: snapshotIntentReadResponse(projection.response),
            });
        })),
        materializations: freezeAvailabilitySnapshotValue(snapshot.materializations.map(clone)),
        snapshots: freezeAvailabilitySnapshotValue(snapshot.snapshots.map((machineSnapshot) => (
            freezeAvailabilitySnapshotValue({
                ...machineSnapshot,
                materializations: freezeAvailabilitySnapshotValue(
                    machineSnapshot.materializations.map(clone),
                ),
            })
        ))),
    });
}

function compareMaterializationRows(left: PluginMachineMaterializationV1, right: PluginMachineMaterializationV1): number {
    if (left.pluginId !== right.pluginId) return left.pluginId < right.pluginId ? -1 : 1;
    return left.materializationId < right.materializationId ? -1 : left.materializationId > right.materializationId ? 1 : 0;
}

/**
 * Merges a complete row-level read of `pluginIds` into the held inventory.
 * The read lists every current Account Machine (filtered to those
 * plugins), so a held Machine it omits has left the Account inventory, exactly
 * as a complete read would show. Other plugins' rows are kept as last-good;
 * their own Availability hints replace them.
 */
function mergeNamedPluginInventory(
    previous: PluginAccountAvailabilitySnapshot | null,
    incoming: PluginAccountAvailabilitySnapshot,
    pluginIds: ReadonlySet<string>,
): Readonly<{
    snapshots: readonly PluginMachineMaterializationSnapshotV1[];
    materializations: readonly PluginMachineMaterializationV1[];
    releases: readonly PluginReleaseFactsV1[];
}> {
    if (incoming.inventoryComplete === false) throw new Error('Plugin Availability row-level read needs complete Machine coverage.');
    const machineKey = (entry: PluginMachineMaterializationSnapshotV1) => `${entry.serverIdentityId}\0${entry.machineId}`;
    const incomingByMachine = new Map(incoming.snapshots.map(entry => [machineKey(entry), entry] as const));
    const snapshots: PluginMachineMaterializationSnapshotV1[] = [];
    for (const held of previous?.snapshots ?? []) {
        const named = incomingByMachine.get(machineKey(held));
        if (!named) continue;
        incomingByMachine.delete(machineKey(held));
        const kept = held.materializations.filter(row => !pluginIds.has(row.pluginId));
        const read = named.materializations.filter(row => pluginIds.has(row.pluginId));
        snapshots.push(kept.length === held.materializations.length && read.length === 0 ? held
            : Object.freeze({ ...held, materializations: Object.freeze([...kept, ...read].sort(compareMaterializationRows)) }));
    }
    // A Machine new to the projection carries only the named plugins' rows;
    // its other plugins arrive with their own Availability hints.
    for (const added of incomingByMachine.values()) {
        snapshots.push(Object.freeze({ ...added,
            materializations: Object.freeze(added.materializations.filter(row => pluginIds.has(row.pluginId))) }));
    }
    const materializations = snapshots.flatMap(entry => entry.materializations);
    const portableRows = indexAvailabilityRows(materializations.filter(row => row.portableRelease), row => row.pluginId);
    const releases = [...(previous?.releases ?? []).filter(release => !pluginIds.has(release.ref.pluginId)),
        ...(incoming.releases ?? []).filter(release => pluginIds.has(release.ref.pluginId))]
        .filter(release => portableRows.get(release.ref.pluginId)?.some(row =>
            isExactPluginMachineMaterializationReleaseCorrespondenceV1(row, release)));
    return Object.freeze({ snapshots, materializations, releases });
}

/**
 * Availability facts carry identity-bound projection proofs: equal data keeps its previous value and
 * anything else is replaced whole (`retainIfEqual`), never rebuilt. Local edits to the ordered
 * snapshot retain the unchanged rows beside them.
 */
function retainAvailabilityRows<T>(
    previous: readonly T[] | undefined,
    next: readonly T[],
    isEqual?: (left: T, right: T) => boolean,
): readonly T[] {
    if (!previous) return next;
    const rows = next.map((row, index) => {
        const prior = previous[index];
        if (prior === undefined) return row;
        if (prior === row) return prior;
        if (isEqual) return isEqual(prior, row) ? prior : row;
        return retainIfEqual(prior, row);
    });
    return previous.length === rows.length && rows.every((row, index) => row === previous[index])
        ? previous : Object.freeze(rows);
}

function cloneArtifact(artifact: PluginAccountAvailabilityArtifactFact): PluginAccountAvailabilityArtifactFact {
    const selected: PluginAccountAvailabilitySelectedArtifactFact = freezeAvailabilitySnapshotValue({
        pluginId: artifact.pluginId,
        contributionId: artifact.contributionId,
        artifactId: artifact.artifactId,
        tier: artifact.tier,
        platform: artifact.platform,
        digest: artifact.digest,
        hostUiApiRange: artifact.hostUiApiRange,
        releaseVersion: artifact.releaseVersion,
    });
    if (!artifact.accountArtifactId) {
        return selected;
    }
    return freezeAvailabilitySnapshotValue({
        ...selected,
        accountArtifactId: artifact.accountArtifactId,
    });
}

function readProjectionForScope(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
): PluginAccountAvailabilitySnapshot | null {
    return state && areServerAccountScopesEqual(state.scope, scope)
        ? state.snapshot
        : null;
}

function awaitsNamedInventory(state: AvailabilityProjectionState | null, pluginId: string): boolean {
    return state?.namedInventoryOnly === true && !state.intentReadsByPluginId.has(pluginId);
}

// Both unavailable answers carry only their reason. Keep them stable across
// reads so origin demand can distinguish Account readiness from a re-render.
const MATERIALIZATION_ADMISSION_NOT_LOADED = Object.freeze({ kind: 'unavailable', code: 'account_availability_not_loaded' });
const MATERIALIZATION_ADMISSION_SCOPE_MISMATCH = Object.freeze({ kind: 'unavailable', code: 'account_availability_scope_mismatch' });

function readMaterializationAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
): PluginMachineMaterializationAdmission {
    if (!state) {
        return MATERIALIZATION_ADMISSION_NOT_LOADED;
    }
    const snapshot = readProjectionForScope(state, scope);
    if (!snapshot) {
        return MATERIALIZATION_ADMISSION_SCOPE_MISMATCH;
    }
    return Object.freeze({
        kind: 'available',
        availabilityCursor: snapshot.availabilityCursor,
        // Administration consumes the same Account intent/release responses,
        // but receives only links qualified by Availability's canonical exact
        // slot matcher. Presentation must not reinterpret raw link counts as
        // exact hosted availability.
        intentReads: Object.freeze(snapshot.intentReads
            .map((projection) => {
                const hosted = readCurrentHostedArtifactAdministrationAdmission(
                    state,
                    scope,
                    { pluginId: projection.pluginId },
                );
                return Object.freeze({
                    pluginId: projection.pluginId,
                    response: Object.freeze({
                        ...projection.response,
                        uiArtifacts: hosted.kind === 'available'
                            ? hosted.uiArtifacts
                            : Object.freeze([]),
                        packageAssets: hosted.kind === 'available'
                            ? hosted.packageAssets
                            : Object.freeze([]),
                    }),
                });
            })),
        // Ingestion already validates, copies and freezes this inventory.
        // Reuse those owned facts until the Account projection replaces them.
        materializations: snapshot.materializations,
        snapshots: snapshot.snapshots,
    });
}

/** Declaration need is descriptive; only the selected runtime grants execution. */
function readManifestDeclaredExecution(manifest: PluginPortableReleaseManifestV1) {
    return {
        daemonActions: manifest.contributes.actions?.some(action => action.execution.target === 'daemon') === true,
        contributionPoints: (manifest.contributes.pluginContributionPoints?.length ?? 0) > 0,
    };
}

function readInstalledPluginsAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    admitted = readMaterializationAdmission(state, scope),
    previous?: Readonly<{ state: AvailabilityProjectionState; installed: PluginAccountInstalledPluginsAdmission }>,
): PluginAccountInstalledPluginsAdmission {
    if (admitted.kind === 'unavailable') return admitted;
    const snapshot = state!.snapshot;
    const completeness = snapshot.inventoryComplete === false ? 'incomplete' : 'complete';
    const plugins = readInstalledPluginRows(state!, scope, admitted.materializations,
        previous?.installed.kind === 'available' ? previous.installed.plugins : [], previous?.state);
    if (previous?.installed.kind === 'available'
        && previous.installed.availabilityCursor === snapshot.availabilityCursor
        && previous.installed.completeness === completeness
        && previous.installed.plugins === plugins) {
        return previous.installed;
    }
    return Object.freeze({
        kind: 'available',
        availabilityCursor: snapshot.availabilityCursor,
        completeness,
        plugins,
    });
}

type InstalledPluginRows = Extract<PluginAccountInstalledPluginsAdmission, { kind: 'available' }>['plugins'];

function projectInstalledActionPresentations(actions: PluginHostBundledUiDeclaration['actionPresentations']) {
    return actions?.length
        ? { actionPresentationsById: Object.freeze(Object.fromEntries(actions.map(({ id, title, dangerLevel, inputHints, confirmation, confirmVerb, irreversible }) =>
            [id, { title, dangerLevel, inputHints, confirmation, confirmVerb, irreversible }]))) }
        : {};
}

function readBundledActionPresentations(bundle: PluginHostBundledUiDeclaration | undefined) {
    if (bundle?.normalizedManifest) return bundle.normalizedManifest.contributes.actions;
    const accountActions = bundle?.presentationManifest?.contributes.actions;
    return accountActions?.length && bundle?.actionPresentations?.length
        ? [...accountActions, ...bundle.actionPresentations]
        : accountActions?.length ? accountActions : bundle?.actionPresentations;
}

type InstalledUiEntryBasis = NonNullable<PluginMachineMaterializationV1['declaredUiEntries']>
    | PluginPortableReleaseManifestV1 | undefined;
type InstalledDeclarationProjection = Readonly<{ model: PluginUiProjectionModel; index: PublishedProjectionPluginIndex }>;
type InstalledDeclarationModels = Map<PluginPortableReleaseManifestV1 | null, Map<InstalledUiEntryBasis, InstalledDeclarationProjection>>;

function daemonDocumentSourceField(
    renderer: Readonly<Record<string, unknown>>,
    daemonResourceIds: ReadonlySet<string> | undefined,
): Readonly<{ requiresDaemonDocumentSource?: true }> {
    const source = renderer.documentSource;
    return source && typeof source === 'object'
        && 'resourceId' in source && typeof source.resourceId === 'string'
        && daemonResourceIds?.has(source.resourceId)
        ? { requiresDaemonDocumentSource: true } : {};
}

function projectInstalledDeclarations(pluginId: string, declaration: PluginPortableReleaseManifestV1 | null,
    declaredUiEntries: PluginMachineMaterializationV1['declaredUiEntries']): PluginUiProjectionModel {
    const registrySources = declaration ? (declaration.contributes?.registrySources ?? []).map(definition =>
        projectPluginRegistrySourceDeclarationV1({ pluginId,
            pluginVersion: declaration.version, definition })) : [];
    const skills = declaration ? (declaration.contributes?.skills ?? []).map(definition =>
        projectPluginSkillDeclarationV1({ pluginId,
            pluginVersion: declaration.version, definition })) : [];
    const subjectKinds = declaration ? (declaration.contributes?.subjectKinds ?? []).map(definition =>
        projectPluginSubjectKindDeclarationV1({ pluginId,
            pluginVersion: declaration.version, definition })) : [];
    const storeKinds = declaration ? (declaration.contributes?.storeKinds ?? []).map(definition =>
        projectPluginStoreKindDeclarationV1({ pluginId,
            pluginVersion: declaration.version, definition })) : [];
    const machineRecipes = declaration ? (declaration.contributes?.machineRecipes ?? []).map(definition => Object.freeze({
        id: buildQualifiedPluginContributionKey({ pluginId, localId: definition.id }),
        pluginId, pluginVersion: declaration.version, definition,
    })) : [];
    const machineSetupPresets = declaration ? (declaration.contributes?.machineSetupPresets ?? []).map(definition => Object.freeze({
        id: buildQualifiedPluginContributionKey({ pluginId, localId: definition.id }),
        pluginId, pluginVersion: declaration.version, definition,
    })) : [];
    const projection = normalizePluginInstalledUiDeclarations(declaredUiEntries ?? {}, undefined,
        undefined, registrySources, skills, storeKinds, subjectKinds, machineRecipes, machineSetupPresets);
    const daemonResourceIds = new Set((declaration?.contributes.resources ?? [])
        .filter(resource => resource.source === 'dynamic' && resource.execution?.target !== 'account')
        .map(resource => resource.id));
    if (daemonResourceIds.size === 0) return preparePluginUiProjectionOrigins(projection);
    // Installed declarations can demand a live read without granting its capability.
    function withDaemonDocumentSource<T extends Readonly<{ renderer: Readonly<Record<string, unknown>> }>>(entries: Readonly<Record<string, T>>) {
        return Object.freeze(Object.fromEntries(Object.entries(entries).map(([id, entry]) => {
            const field = daemonDocumentSourceField(entry.renderer, daemonResourceIds);
            return [id, field.requiresDaemonDocumentSource ? Object.freeze({ ...entry, ...field }) : entry];
        })));
    }
    return preparePluginUiProjectionOrigins(Object.freeze({ ...projection,
        surfacePlacementsById: withDaemonDocumentSource(projection.surfacePlacementsById),
        settingsPagesById: withDaemonDocumentSource(projection.settingsPagesById),
    }));
}

/** The same declaration projection serves census ingestion and a single bundle's fulfillment. */
function readInstalledPluginRows(state: AvailabilityProjectionState, scope: ServerAccountScope,
    materializations: readonly PluginMachineMaterializationV1[], previous: InstalledPluginRows,
    previousState?: AvailabilityProjectionState): InstalledPluginRows {
    const previousInstallations = new Map(previous.flatMap(plugin => plugin.installations.map(installation =>
        [materializationLookupKey(installation.materialization), installation] as const)));
    const previousPlugins = new Map(previous.map(plugin => [plugin.pluginId, plugin] as const));
    const byPluginId = new Map<string, PluginAccountInstalledPluginInstallation[]>();
    const actionPresentations = new Map<PluginPortableReleaseManifestV1 | PreparedBundledUiDeclaration | undefined,
        ReturnType<typeof projectInstalledActionPresentations>>();
    const releaseInputs = new Map<string, Readonly<{ releases: readonly PluginReleaseFactsV1[]; unchanged: boolean;
        declarations: InstalledDeclarationModels }>>();
    for (const materialization of materializations) {
        const { pluginId } = materialization;
        let input = releaseInputs.get(pluginId);
        if (!input) {
            const censusReleases = state.releasesByPluginId.get(pluginId) ?? [];
            const intents = state.intentReadsByPluginId.get(pluginId) ?? [];
            const oldReleases = previousState?.releasesByPluginId.get(pluginId) ?? [];
            const oldIntents = previousState?.intentReadsByPluginId.get(pluginId) ?? [];
            input = {
                releases: [...censusReleases, ...intents.flatMap(({ response }) => response.release ? [response.release] : [])],
                declarations: new Map(),
                unchanged: previousState !== undefined
                    && previousState.bundledUiByPluginId.get(pluginId) === state.bundledUiByPluginId.get(pluginId)
                    && previousState.retiredPluginIds?.includes(pluginId) === state.retiredPluginIds?.includes(pluginId)
                    && oldReleases.length === censusReleases.length && oldReleases.every((release, index) => release === censusReleases[index])
                    && oldIntents.length === intents.length && oldIntents.every(({ response }, index) =>
                        response.release === intents[index]!.response.release
                        && sameAccountPluginIntent(response.intent, intents[index]!.response.intent)),
            };
            releaseInputs.set(pluginId, input);
        }
        const installations = byPluginId.get(pluginId) ?? [];
        byPluginId.set(pluginId, installations);
        const key = materializationLookupKey(materialization);
        const incumbent = previousInstallations.get(key);
        // A duplicate identity can change installed-release admission even when
        // this row survives the census. A unique held row shares its exact input.
        if (input.unchanged && incumbent?.materialization === materialization
            && (!materialization.portableRelease || (state.materializationsByIdentity.get(key)?.length === 1
                && previousState?.materializationsByIdentity.get(key)?.length === 1))) {
            installations.push(incumbent);
            continue;
        }
        const releases = input.releases.filter(release =>
            isExactPluginMachineMaterializationReleaseCorrespondenceV1(materialization, release));
        const uniqueReleases = new Map(releases.map(release => [release.archiveDigestSha256, release]));
        const release = uniqueReleases.size === 1 ? [...uniqueReleases.values()][0]! : null;
        // Machine census rows omit live manifests. The app's admitted bundled
        // declaration supplies presentation for the same installed coordinate.
        const bundles = state!.bundledUiByPluginId.get(materialization.pluginId) ?? [];
        const bundle = materialization.sourceClass === 'bundledFirstParty' && bundles.length === 1
            && bundles[0]!.pluginVersion === materialization.version ? bundles[0] : undefined;
        const contributorDeclaration = release?.normalizedManifest ?? materialization.declaredManifest
            ?? bundle?.normalizedManifest ?? null;
        const declaration = contributorDeclaration ?? bundle?.presentationManifest ?? null;
        const actionPlacements = contributorDeclaration?.contributes.actions ?? bundle?.actionPlacements;
        let uiModel = incumbent && sameMaterializationRowUnclocked(incumbent.materialization, materialization) && incumbent.declaration === declaration
            && incumbent.release === release ? incumbent.uiModel : undefined;
        if (!uiModel) {
            let byEntries = input.declarations.get(declaration);
            if (!byEntries) input.declarations.set(declaration, byEntries = new Map());
            // The app's bundled projection owns renderer bytes for this exact installed version.
            // Machine declarations can describe the plugin without the app's compiled graphs.
            const entriesBasis = bundle?.entriesById ?? materialization.declaredUiEntries ?? release?.normalizedManifest;
            let declarations = byEntries.get(entriesBasis);
            if (!declarations) {
                const entries = bundle?.entriesById ?? materialization.declaredUiEntries
                    ?? (release ? projectPluginPortableUiDeclarationsV1(release.normalizedManifest) : undefined);
                const model = projectInstalledDeclarations(pluginId, declaration, entries);
                declarations = { model, index: prepareProjectionPluginIndex(model) };
                byEntries.set(entriesBasis, declarations);
            }
            const actionSource = contributorDeclaration ?? bundle;
            let actions = actionPresentations.get(actionSource);
            if (!actions) {
                actions = projectInstalledActionPresentations(contributorDeclaration
                    ? contributorDeclaration.contributes.actions : readBundledActionPresentations(bundle));
                actionPresentations.set(actionSource, actions);
            }
            const installationModel = projectPluginUiInstalledPackage(declarations.model, {
                id: materialization.pluginId,
                displayName: declaration ? resolvePluginLocalizedStringV2Text(declaration.displayName) : materialization.pluginId,
                version: materialization.version,
                enabled: materialization.enabled,
                source: { kind: materialization.sourceClass, locator: materialization.materializationId },
                ...(declaration?.executionTarget ? { executionTarget: declaration.executionTarget } : {}),
                ...(declaration ? { declaredExecution: readManifestDeclaredExecution(declaration) } : {}),
                ...actions,
            });
            // A full manifest replacing its summary can carry the same UI facts.
            uiModel = retainIfEqual(incumbent?.uiModel, installationModel);
            if (uiModel === installationModel) {
                // Only the installed-package dictionary differs from the shared declarations.
                uiModel = publishProjectionWithInstalledPackages(installationModel, declarations.index, declarations.model);
            }
        }
        // Portable declarations can arrive from the immutable release reader.
        // Release-less content stays with the live source: no census producer
        // will complete preparation of an omitted manifest or UI declaration.
        const missingDeclarationState = materialization.portableRelease ? 'preparing' : 'unavailable';
        const declarationState = declaration ? 'known' : missingDeclarationState;
        const uiDeclarationState = materialization.declaredUiEntries !== undefined || release ? 'known' : missingDeclarationState;
        const execution = classifyMaterializationRelease(state, scope, materialization);
        if (incumbent
            && incumbent.materialization === materialization
            && incumbent.declaration === declaration
            && incumbent.contributorDeclaration === contributorDeclaration
            && incumbent.actionPlacements === actionPlacements
            && incumbent.declarationState === declarationState
            && incumbent.uiDeclarationState === uiDeclarationState
            && incumbent.release === release
            && incumbent.uiModel === uiModel
            && sameReleaseClassification(incumbent.execution, execution)) {
            installations.push(incumbent);
        } else {
            installations.push(Object.freeze({
                materialization,
                declaration,
                contributorDeclaration,
                actionPlacements,
                declarationState,
                uiDeclarationState,
                release,
                execution,
                uiModel,
            }));
        }
    }
    const plugins = [...byPluginId].sort(([a], [b]) => compareCodeUnits(a, b)).map(([pluginId, installations]) => {
        const prior = previousPlugins.get(pluginId);
        if (prior && prior.installations.length === installations.length
            && installations.every((inst, index) => inst === prior.installations[index])) {
            return prior;
        }
        return Object.freeze({
            pluginId,
            installations: Object.freeze(installations),
        });
    });
    // A cursor-only republication keeps the list, so consumers' per-list facts still hold.
    return plugins.length === previous.length && plugins.every((plugin, index) => plugin === previous[index])
        ? previous : Object.freeze(plugins);
}

type CurrentReleaseAdmission =
    | Readonly<{
        kind: 'available';
        availabilityCursor: number;
        hostingCapability: PluginAccountAvailabilityIntentReadResponseV1['hostingCapability'];
        intent: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['intent']>;
        release: NonNullable<PluginAccountAvailabilityIntentReadResponseV1['release']>;
        uiArtifacts: PluginAccountAvailabilityIntentReadResponseV1['uiArtifacts'];
        packageAssets: PluginAccountAvailabilityIntentReadResponseV1['packageAssets'];
    }>
    | Readonly<{
        kind: 'unavailable';
        code: Extract<PluginAccountAvailabilityReleaseSelectionAdmission, { kind: 'unavailable' }>['code'];
    }>;

function readCurrentReleaseAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    pluginId: string,
): CurrentReleaseAdmission {
    if (!state) {
        return Object.freeze({ kind: 'unavailable', code: 'account_availability_not_loaded' });
    }
    const snapshot = readProjectionForScope(state, scope);
    if (!snapshot) {
        return Object.freeze({ kind: 'unavailable', code: 'account_availability_scope_mismatch' });
    }
    if (awaitsNamedInventory(state, pluginId)) return MATERIALIZATION_ADMISSION_NOT_LOADED;
    const projections = state.intentReadsByPluginId.get(pluginId) ?? [];
    if (projections.length === 0) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
    }
    if (projections.length !== 1) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_slot_ambiguous' });
    }
    const response = projections[0]!.response;
    const intent = response.intent;
    const release = selectPluginAccountReleaseV1({ pluginId, intentRead: response, purpose: 'declaration' });
    if (!intent || !release || typeof release === 'string') {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
    }
    return Object.freeze({
        kind: 'available',
        availabilityCursor: response.availabilityCursor,
        hostingCapability: response.hostingCapability,
        intent,
        release,
        uiArtifacts: response.uiArtifacts,
        packageAssets: response.packageAssets,
    });
}

function readCurrentReleaseSelectionAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    input: Readonly<{ pluginId: string }>,
): PluginAccountAvailabilityReleaseSelectionAdmission {
    const current = readCurrentReleaseAdmission(state, scope, input.pluginId);
    if (current.kind !== 'available') return current;
    return Object.freeze({
        kind: 'available',
        availabilityCursor: current.availabilityCursor,
        intent: cloneSelectionIntent(current.intent),
        release: Object.freeze({
            ref: Object.freeze({ ...current.release.ref }),
            normalizedManifest: current.release.normalizedManifest,
        }),
    });
}

function readCurrentHostedArtifactAdministrationAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    input: Readonly<{ pluginId: string }>,
): PluginAccountAvailabilityHostedArtifactAdministrationAdmission {
    const current = readCurrentReleaseAdmission(state, scope, input.pluginId);
    if (current.kind !== 'available') return current;
    const uiArtifacts = current.release.uiSlots.flatMap((slot) => {
        const exact = selectExactHostedLinks(current, slot);
        return exact.length === 1 ? [exact[0]!] : [];
    });
    const packageAssets = selectExactHostedPackageAssetLinks(current);
    return Object.freeze({
        kind: 'available',
        availabilityCursor: current.availabilityCursor,
        hostingCapability: current.hostingCapability,
        intent: cloneSelectionIntent(current.intent),
        release: Object.freeze({
            ref: Object.freeze({ ...current.release.ref }),
            uiSlots: current.release.uiSlots,
            packageAssetArchive: current.release.packageAssetArchive,
        }),
        uiArtifacts: Object.freeze(uiArtifacts),
        packageAssets: Object.freeze(packageAssets.length === 1 ? packageAssets : []),
    });
}

/** Exact installed custody may admit local UI bytes, never Account intent or hosted publication. */
function readInstalledReleaseAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    pluginId: string,
    origin: PluginMachineExecutionOriginV1 | null | undefined,
): Readonly<{ availabilityCursor: number; release: PluginReleaseFactsV1 }> | null {
    const snapshot = readProjectionForScope(state, scope);
    if (!snapshot || !origin || !('materializationRef' in origin)
        || origin.materializationRef.pluginId !== pluginId || state?.retiredPluginIds?.includes(pluginId)) return null;
    const intents = state!.intentReadsByPluginId.get(pluginId) ?? [];
    // A Data-only declaration claim selects no Account release. Exact installed
    // custody remains authoritative; disabled or version-selected intent does not.
    if (intents.length !== 1) return null;
    const intent = intents[0]!.response.intent;
    if (intent !== null && (!intent.enabled || intent.desiredVersion !== null)) return null;
    const rows = state!.materializationsByIdentity.get(materializationLookupKey({
        ...origin.materializationRef, serverIdentityId: origin.serverIdentityId,
    })) ?? [];
    if (rows.length !== 1) return null;
    const materialization = rows[0]!;
    if (!materialization.enabled || materialization.trustState !== 'trusted' || !materialization.portableRelease) return null;
    const releases = (state!.releasesByPluginId.get(pluginId) ?? []).filter(release =>
        isExactPluginMachineMaterializationReleaseCorrespondenceV1(materialization, release));
    if (releases.length !== 1) return null;
    return Object.freeze({ availabilityCursor: snapshot.availabilityCursor, release: releases[0]! });
}

function classifyMaterializationRelease(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    materialization: PluginMachineMaterializationV1,
): PluginAccountAvailabilityReleaseClassificationV1 {
    const identity = projectPluginAccountAvailabilityMaterializationIdentity(materialization);
    if (!materialization.portableRelease) {
        return Object.freeze({ ...identity, releaseContent: 'unknown',
            validation: Object.freeze({ kind: 'rejected', reason: 'non_portable' }) });
    }
    const current = readCurrentReleaseAdmission(state, scope, materialization.pluginId);
    if (current.kind !== 'available') {
        const installed = readInstalledReleaseAdmission(state, scope, materialization.pluginId, identity);
        if (installed && isExactPluginMachineMaterializationReleaseCorrespondenceV1(materialization, installed.release)) {
            return Object.freeze({ ...identity, releaseContent: 'matched', accountReleaseChoice: 'initial',
                validation: Object.freeze({ kind: 'admitted' }) });
        }
        return Object.freeze({
            ...identity,
            releaseContent: 'unknown',
            validation: Object.freeze({ kind: 'rejected', reason: 'release_unavailable' }),
        });
    }
    if (materialization.pluginId !== current.intent.pluginId) {
        return Object.freeze({
            ...identity,
            releaseContent: 'unknown',
            validation: Object.freeze({ kind: 'rejected', reason: 'plugin_mismatch' }),
        });
    }
    const releaseContent = isExactPluginMachineMaterializationReleaseCorrespondenceV1(
        materialization,
        current.release,
    )
        ? 'matched'
        : 'conflict';
    const offersNewerRelease = releaseContent === 'conflict' && current.intent.enabled
        && materialization.enabled && materialization.trustState === 'trusted'
        && compareSemVer(materialization.version, current.release.ref.version) === 1
        && (state?.releasesByPluginId.get(materialization.pluginId) ?? []).some(release =>
            isExactPluginMachineMaterializationReleaseCorrespondenceV1(materialization, release));
    return Object.freeze({
        ...identity,
        releaseContent,
        ...(offersNewerRelease ? { accountReleaseChoice: 'newer' as const } : {}),
        validation: current.intent.enabled
            ? Object.freeze({ kind: 'admitted' as const })
            : Object.freeze({ kind: 'rejected' as const, reason: 'disabled' as const }),
    });
}

type CurrentHostedSlotSelection =
    | Readonly<{
        kind: 'available';
        releaseSlot: PluginAccountAvailabilityReleaseUiSlot;
        /**
         * True only when the operator capability and the present Account
         * opt-in both admit Account hosting for this release.
         */
        accountHostedEnabled: boolean;
        exactHostedLink: PluginAccountAvailabilityIntentReadResponseV1['uiArtifacts'][number] | null;
    }>
    | Readonly<{
        kind: 'unavailable';
        code: 'artifact_not_current' | 'artifact_slot_ambiguous';
    }>;

/**
 * The single derivation of "which declared release slot does this coordinate
 * name, and does the Account already host its exact archive". Artifact
 * admission and hosted-publication admission are two readings of that one
 * fact; deriving it twice would let a reader and a publisher disagree about
 * whether a slot is already hosted.
 */
function selectCurrentHostedSlot(
    current: Extract<CurrentReleaseAdmission, { kind: 'available' }>,
    slot: PluginAccountAvailabilityArtifactSlot,
): CurrentHostedSlotSelection {
    const selected = selectReleaseSlot(current.release, slot);
    if (selected.kind !== 'available') return selected;
    const releaseSlot = selected.releaseSlot;
    const exactHostedLinks = selectExactHostedLinks(current, releaseSlot);
    // Hosting continues to require Account intent even for an installed renderer.
    const accountHostedEnabled = isAccountArtifactHostingAdmitted(current);
    return Object.freeze({
        kind: 'available', releaseSlot, accountHostedEnabled,
        exactHostedLink: accountHostedEnabled && exactHostedLinks.length === 1 ? exactHostedLinks[0]! : null,
    });
}

function selectReleaseSlot(
    release: PluginReleaseFactsV1,
    slot: PluginAccountAvailabilityArtifactSlot,
): Readonly<{ kind: 'available'; releaseSlot: PluginAccountAvailabilityReleaseUiSlot }>
    | Readonly<{ kind: 'unavailable'; code: 'artifact_not_current' | 'artifact_slot_ambiguous' }> {
    const releaseSlots = release.uiSlots.filter((candidate) => (
        candidate.contributionId === slot.contributionId
        && candidate.tier === slot.tier
        && candidate.platform === slot.platform
    ));
    if (releaseSlots.length === 0) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
    }
    if (releaseSlots.length !== 1) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_slot_ambiguous' });
    }
    return Object.freeze({ kind: 'available', releaseSlot: releaseSlots[0]! });
}

function selectExactHostedLinks(
    current: Extract<CurrentReleaseAdmission, { kind: 'available' }>,
    releaseSlot: PluginAccountAvailabilityReleaseUiSlot,
) {
    return current.uiArtifacts.filter((link) => (
        link.release.pluginId === current.release.ref.pluginId
        && link.release.version === current.release.ref.version
        && link.contributionId === releaseSlot.contributionId
        && link.tier === releaseSlot.tier
        && link.platform === releaseSlot.platform
        && link.artifactDigest === releaseSlot.artifactDigest
        && isPluginUiReleaseSlotCompatibleWithArtifactLinkV1(
            releaseSlot,
            link,
        )
    ));
}

function readCurrentArtifactAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    slot: PluginAccountAvailabilityArtifactSlot,
    hostBundledUi: readonly PreparedBundledUiDeclaration[] = [],
    executionOrigin?: PluginMachineExecutionOriginV1 | null,
    daemonProjectionSelection?: PluginDaemonProjectionArtifactSelection,
): PluginAccountAvailabilityArtifactAdmission {
    const current = readCurrentReleaseAdmission(state, scope, slot.pluginId);
    if (current.kind !== 'available') {
        if (daemonProjectionSelection) {
            const snapshot = readCurrentNonPortableUiSnapshot(state, scope, slot.pluginId);
            if (!snapshot) return current;
            const selected = daemonProjectionSelection;
            if (!selected.occurrenceId.trim()
                || selected.artifact.pluginId !== slot.pluginId
                || selected.artifact.contributionId !== slot.contributionId
                || selected.artifact.tier !== slot.tier
                || selected.artifact.platform !== slot.platform) {
                return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
            }
            try {
                if (!selected.isCurrent()) return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
            } catch {
                return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
            }
            return Object.freeze({ kind: 'available', availabilityCursor: snapshot.availabilityCursor,
                suppliedByMachine: true, artifact: cloneArtifact(selected.artifact) });
        }
        const installed = readInstalledReleaseAdmission(state, scope, slot.pluginId, executionOrigin);
        if (installed) {
            const selected = selectReleaseSlot(installed.release, slot);
            if (selected.kind !== 'available') return selected;
            const artifact = selected.releaseSlot;
            return Object.freeze({ kind: 'available', availabilityCursor: installed.availabilityCursor, suppliedByMachine: true,
                artifact: Object.freeze({ ...slot, artifactId: artifact.artifactId, digest: artifact.artifactDigest,
                    hostUiApiRange: artifact.hostUiApiRange, releaseVersion: installed.release.ref.version }) });
        }
        const bundled = readCurrentHostBundle(state, scope, hostBundledUi, slot.pluginId);
        if (bundled) {
            const artifacts = (bundled.artifactGraphsByContributionId.get(slot.contributionId) ?? [])
                .filter(graph => graph.tier === slot.tier);
            if (artifacts.length > 1) return Object.freeze({ kind: 'unavailable', code: 'artifact_slot_ambiguous' });
            if (artifacts.length === 1) {
                const artifact = artifacts[0]!;
                return Object.freeze({ kind: 'available', availabilityCursor: state!.snapshot.availabilityCursor,
                    artifact: Object.freeze({ ...slot, artifactId: artifact.artifactId, digest: artifact.digest,
                        hostUiApiRange: artifact.hostUiApiRange, releaseVersion: bundled.pluginVersion }) });
            }
        }
        return current;
    }
    if (!current.intent.enabled) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
    }
    const hosted = selectCurrentHostedSlot(current, slot);
    if (hosted.kind !== 'available') {
        return Object.freeze({ kind: 'unavailable', code: hosted.code });
    }
    const releaseSlot = hosted.releaseSlot;
    const selected: PluginAccountAvailabilitySelectedArtifactFact = Object.freeze({
        pluginId: slot.pluginId,
        contributionId: releaseSlot.contributionId,
        artifactId: releaseSlot.artifactId,
        tier: releaseSlot.tier,
        platform: releaseSlot.platform,
        digest: releaseSlot.artifactDigest,
        hostUiApiRange: releaseSlot.hostUiApiRange,
        releaseVersion: current.release.ref.version,
    });
    const exactHostedLink = hosted.exactHostedLink;
    const artifact: PluginAccountAvailabilityArtifactFact = exactHostedLink
        ? Object.freeze({
            ...selected,
            accountArtifactId: exactHostedLink.accountArtifactId,
        })
        : selected;
    return Object.freeze({
        kind: 'available',
        availabilityCursor: current.availabilityCursor,
        artifact: cloneArtifact(artifact),
    });
}

/** Shared Account eligibility for bundled and explicitly selected development UI. */
function readCurrentNonPortableUiSnapshot(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    pluginId: string,
): PluginAccountAvailabilitySnapshot | null {
    const snapshot = readProjectionForScope(state, scope);
    if (!snapshot || state?.retiredPluginIds?.includes(pluginId) || awaitsNamedInventory(state, pluginId)) return null;
    const intents = state!.intentReadsByPluginId.get(pluginId) ?? [];
    if (intents.length > 1 || intents.some(entry => entry.response.intent
        && (entry.response.intent.pluginId !== pluginId
            || !entry.response.intent.enabled || entry.response.intent.desiredVersion !== null))) return null;
    return snapshot;
}

function readCurrentHostBundle(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    hostBundledUi: readonly PreparedBundledUiDeclaration[],
    pluginId: string,
): PreparedBundledUiDeclaration | null {
    if (!readCurrentNonPortableUiSnapshot(state, scope, pluginId)) return null;
    if (hostBundledUi.length === 0) return null;
    const indexed = state!.bundledUiByPluginId.get(pluginId);
    if (indexed) return indexed.length === 1 ? indexed[0]! : null;
    const bundles = hostBundledUi.filter(candidate => candidate.pluginId === pluginId);
    return bundles.length === 1 ? bundles[0]! : null;
}

type BundledTargetedDeclarationLoader = NonNullable<PluginHostBundledUiDeclaration['loadTargetedDeclarations']>[string];

type BundledAccountExecution = NonNullable<Parameters<typeof resolvePluginAccountExecutionSelectionV1>[0]['bundled']>;

type PreparedBundledUiDeclaration = PluginHostBundledUiDeclaration & Readonly<{
    accountExecution: BundledAccountExecution | null;
    accountPresentation: BundledAccountExecution | null;
    accountActionArtifactGraphs: readonly PluginUiArtifactsManifestEntryV2[];
    artifactGraphsByContributionId: ReadonlyMap<string, readonly PluginUiArtifactsManifestEntryV2[]>;
}>;

/** Acquisition owns immutable content; selection still reads current Account policy. */
function indexReactNativeArtifactGraphsByArtifactAndExport(
    graphs: readonly PluginUiArtifactsManifestEntryV2[],
): Map<string, Extract<PluginUiArtifactsManifestEntryV2, { tier: 'reactNative' }>[]> {
    const byArtifactAndExport = new Map<string, Extract<PluginUiArtifactsManifestEntryV2, { tier: 'reactNative' }>[]>();
    for (let i = 0; i < graphs.length; i += 1) {
        const graph = graphs[i]!;
        if (graph.tier !== 'reactNative') continue;
        const exportsList = (graph as Readonly<{ executable?: Readonly<{ exports?: readonly string[] }> }>).executable?.exports;
        if (!Array.isArray(exportsList) || exportsList.length === 0) continue;
        for (let e = 0; e < exportsList.length; e += 1) {
            const key = `${graph.artifactId}\u0000${exportsList[e]!}`;
            let list = byArtifactAndExport.get(key);
            if (!list) {
                list = [];
                byArtifactAndExport.set(key, list);
            }
            list.push(graph);
        }
    }
    return byArtifactAndExport;
}

function prepareBundledUiDeclarations(bundles: readonly PluginHostBundledUiDeclaration[]): readonly PreparedBundledUiDeclaration[] {
    return Object.freeze(bundles.map(bundle => {
        // These static declarations come from the build-owned semantic producer.
        // Preserve that admitted graph rather than re-parsing or cloning it.
        const declaration = freezeDeepDeclaration(bundle);
        const sourceManifest = declaration.normalizedManifest?.id === declaration.pluginId
            && declaration.normalizedManifest.version === declaration.pluginVersion ? declaration.normalizedManifest : null;
        const presentationManifest = sourceManifest ?? declaration.presentationManifest ?? null;
        // Serialized compiler output needs immutable schema-byte ownership.
        // Executable point parsers are acquired only by their demand-time reader.
        const contributes = sourceManifest ? preparePluginContributionPointDeclarationsV1(sourceManifest.contributes) : null;
        const manifest = sourceManifest && contributes && contributes !== sourceManifest.contributes
            ? (() => {
                const next = { ...sourceManifest, contributes };
                forwardPrecomputedDeclarationFields(sourceManifest, next);
                return freezeDeepDeclaration(next);
            })()
            : sourceManifest;
        const artifactGraphs = declaration.artifactGraphs ?? Object.freeze([]);
        const accountActionArtifactGraphs = distinctAccountActionArtifactGraphs(artifactGraphs);
        const accountExecution = manifest ? createPluginAccountBundledSelectionV1({ packageName: declaration.packageName, manifest }) : null;
        const accountPresentation = presentationManifest
            ? createPluginAccountBundledSelectionV1({ packageName: declaration.packageName, manifest: presentationManifest }) : null;
        const entriesById = declaration.entriesById;
        const declaredArtifactGraphs = Object.values(entriesById).flatMap(entry => {
            const graph = entry.artifactGraph as PluginUiArtifactsManifestEntryV2 | undefined;
            return typeof entry.contributionId === 'string' && graph
                ? [Object.freeze({ contributionId: entry.contributionId, graph })] : [];
        });
        // The catalog owns executable slot coordinates. Client contributions
        // borrow Account custody too; their UI realm does not require a Machine.
        if (accountPresentation && presentationManifest) {
            const reactNativeGraphsBySlot = indexReactNativeArtifactGraphsByArtifactAndExport(accountActionArtifactGraphs);
            const slots = [...derivePluginAccountExecutionArtifactSlots(presentationManifest.contributes)
                .map(({ contributionId, registrationRight }) => ({ contributionId, reference: registrationRight.target })),
                ...derivePluginContributionRegistrationRights(presentationManifest.contributes).flatMap(right =>
                    right.target.realm === 'client'
                        ? [{ contributionId: right.family === 'actions' ? right.localId : `${right.family}/${right.localId}`, reference: right.target }] : [])];
            for (const { contributionId, reference } of slots) {
                const matched = reactNativeGraphsBySlot.get(`${reference.artifactId}\u0000${reference.exportName}`);
                if (!matched) continue;
                for (let j = 0; j < matched.length; j += 1) {
                    declaredArtifactGraphs.push(Object.freeze({ contributionId, graph: matched[j]! }));
                }
            }
        }
        const artifactGraphsByContributionId = new Map([...indexAvailabilityRows(declaredArtifactGraphs, entry => entry.contributionId)]
            .map(([id, entries]) => [id, Object.freeze(entries.map(entry => entry.graph))]));
        return Object.freeze({
            ...declaration,
            entriesById,
            artifactGraphs,
            accountActionArtifactGraphs,
            artifactGraphsByContributionId,
            ...(manifest ? { normalizedManifest: manifest } : {}),
            accountExecution,
            accountPresentation,
        });
    }));
}

function readAccountExecutionSelection(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    pluginId: string,
    presentation = false,
): PluginAccountExecutionAdmission {
    const snapshot = readProjectionForScope(state, scope);
    if (!snapshot) return Object.freeze({ kind: 'unavailable', code: state
        ? 'account_availability_scope_mismatch' : 'account_availability_not_loaded' });
    if (state?.retiredPluginIds?.includes(pluginId)) return Object.freeze({ kind: 'unavailable', code: 'plugin_account_execution_unavailable', withdrawn: true });
    if (awaitsNamedInventory(state, pluginId)) return MATERIALIZATION_ADMISSION_NOT_LOADED;
    const reads = state!.intentReadsByPluginId.get(pluginId) ?? [];
    if (reads.length > 1) return Object.freeze({ kind: 'unavailable', code: 'plugin_release_unavailable' });
    const bundles = state!.bundledUiByPluginId.get(pluginId) ?? [];
    const bundle = bundles.length === 1 ? bundles[0] : undefined;
    const bundled = presentation ? bundle?.accountPresentation : bundle?.accountExecution;
    const selected = resolvePluginAccountExecutionSelectionV1({ pluginId, intentRead: reads[0]?.response ?? null,
        ...(bundled ? { bundled } : {}),
    });
    return selected.kind === 'unavailable' && selected.code === 'plugin_account_execution_unavailable'
        && !presentation && bundle?.loadDeclaration && !bundle.accountExecution
        ? Object.freeze({ kind: 'unavailable', code: 'plugin_ui_declaration_pending' }) : selected;
}

function readAccountExecutionSelections(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    hostBundledUi: readonly PreparedBundledUiDeclaration[],
    presentation = false,
): readonly Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>[] {
    const snapshot = readProjectionForScope(state, scope);
    if (!snapshot) return Object.freeze([]);
    const pluginIds = new Set([...snapshot.intentReads.map(row => row.pluginId), ...hostBundledUi.map(row => row.pluginId)]);
    return Object.freeze([...pluginIds].sort().flatMap(pluginId => {
        const selected = readAccountExecutionSelection(state, scope, pluginId, presentation);
        return selected.kind === 'available' ? [selected] : [];
    }));
}

/** First paint empties contribution families; the bundle's demand index names the ones it has. */
const DECLARATION_DEMAND_INDEX = {
    machineProvisioners: 'hasMachineProvisioners', deploymentTargets: 'hasDeploymentTargets',
    machineRecipes: 'hasMachineRecipes', settings: 'hasLeveledSettings',
} as const satisfies Partial<Record<keyof PluginPortableReleaseManifestV1['contributes'], keyof PluginHostBundledUiDeclaration>>;
type DeclarationDemandFamily = keyof typeof DECLARATION_DEMAND_INDEX;

function readDeclarationDemandCandidates(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    hostBundledUi: readonly PreparedBundledUiDeclaration[],
    family: DeclarationDemandFamily,
) {
    return readAccountExecutionSelections(state, scope, hostBundledUi, true)
        .filter(selection => (selection.manifest.contributes[family]?.length ?? 0) > 0
            || selection.release === null && hostBundledUi.some(bundle => bundle.pluginId === selection.manifest.id
                && bundle[DECLARATION_DEMAND_INDEX[family]] === true));
}

function accountActionArtifactGraphs(
    selection: Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>,
    hostBundledUi: readonly PreparedBundledUiDeclaration[],
): readonly PluginUiArtifactsManifestEntryV2[] {
    // Bundled declarations are immutable for this reader's lifetime. Prepare
    // their graph identity once, not in each live Artifact currentness predicate.
    if (!selection.release) return hostBundledUi.find(bundle => bundle.pluginId === selection.manifest.id)?.accountActionArtifactGraphs ?? [];
    return distinctAccountActionArtifactGraphs(selection.release.uiSlots.flatMap(slot => slot.artifactGraph ? [slot.artifactGraph] : []));
}

function distinctAccountActionArtifactGraphs(graphs: readonly PluginUiArtifactsManifestEntryV2[]): readonly PluginUiArtifactsManifestEntryV2[] {
    return Object.freeze([...new Map(graphs.map(graph => [createCanonicalJsonSigningInput(graph), graph])).values()]);
}

/**
 * Admits one exact declared slot for present-client Account-hosted
 * publication. It is deliberately not Artifact admission: it grants no byte
 * source and it is available only while the operator capability, the Account
 * opt-in, and the current release all admit hosting AND no exact qualified
 * link exists yet.
 */
function readCurrentHostedPublicationAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    slot: PluginAccountAvailabilityArtifactSlot,
): PluginAccountAvailabilityHostedPublicationAdmission {
    const current = readCurrentReleaseAdmission(state, scope, slot.pluginId);
    if (current.kind !== 'available') {
        return Object.freeze({ kind: 'unavailable', code: current.code });
    }
    if (!current.intent.enabled) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
    }
    const hosted = selectCurrentHostedSlot(current, slot);
    if (hosted.kind !== 'available') {
        return Object.freeze({ kind: 'unavailable', code: hosted.code });
    }
    if (!hosted.accountHostedEnabled) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_hosting_not_admitted' });
    }
    if (hosted.exactHostedLink) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_already_hosted' });
    }
    return Object.freeze({
        kind: 'available',
        availabilityCursor: current.availabilityCursor,
        target: freezeAvailabilitySnapshotValue({
            release: freezeAvailabilitySnapshotValue({ ...current.release.ref }),
            slot: freezeAvailabilitySnapshotValue({ ...hosted.releaseSlot }),
        }),
    });
}

function clonePackageAssetDescriptor(
    descriptor: PackageAssetArchiveDescriptorV1,
): PackageAssetArchiveDescriptorV1 {
    return freezeAvailabilitySnapshotValue({
        archiveDigestSha256: descriptor.archiveDigestSha256,
        resources: freezeAvailabilitySnapshotValue(descriptor.resources.map((resource) => freezeAvailabilitySnapshotValue({ ...resource }))),
    });
}

function isAccountArtifactHostingAdmitted(current: Extract<CurrentReleaseAdmission, { kind: 'available' }>): boolean {
    return current.hostingCapability.enabled === true && current.intent.offlineUiHosting === 'enabled';
}

function selectExactHostedPackageAssetLinks(current: Extract<CurrentReleaseAdmission, { kind: 'available' }>) {
    return current.packageAssets.filter((link) => (
        link.release.pluginId === current.release.ref.pluginId
        && link.release.version === current.release.ref.version
        && link.descriptor.archiveDigestSha256 === current.release.packageAssetArchive.archiveDigestSha256
        && (link.descriptor.resources === current.release.packageAssetArchive.resources || sameStrictJsonValue(link.descriptor.resources, current.release.packageAssetArchive.resources, { omitUndefinedObjectMembers: true }))
    ));
}

function readCurrentHostedPackageAssetPublicationAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    input: Readonly<{ pluginId: string }>,
): PluginAccountAvailabilityHostedPackageAssetPublicationAdmission {
    const current = readCurrentReleaseAdmission(state, scope, input.pluginId);
    if (current.kind !== 'available') return current;
    if (!current.intent.enabled || current.release.packageAssetArchive.resources.length === 0) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
    }
    if (!isAccountArtifactHostingAdmitted(current)) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_hosting_not_admitted' });
    }
    const links = selectExactHostedPackageAssetLinks(current);
    if (links.length > 1) return Object.freeze({ kind: 'unavailable', code: 'artifact_slot_ambiguous' });
    if (links.length === 1) return Object.freeze({ kind: 'unavailable', code: 'artifact_already_hosted' });
    return Object.freeze({
        kind: 'available',
        availabilityCursor: current.availabilityCursor,
        target: Object.freeze({
            release: Object.freeze({ ...current.release.ref }),
            normalizedManifest: current.release.normalizedManifest,
            descriptor: current.release.packageAssetArchive,
        }),
    });
}

function readCurrentPackageAssetAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    input: Readonly<{ pluginId: string }>,
): PluginAccountAvailabilityPackageAssetAdmission {
    const current = readCurrentReleaseAdmission(state, scope, input.pluginId);
    if (current.kind !== 'available') return current;
    if (!current.intent.enabled) {
        return Object.freeze({ kind: 'unavailable', code: 'artifact_not_current' });
    }
    return Object.freeze({
        kind: 'available',
        availabilityCursor: current.availabilityCursor,
        packageAsset: Object.freeze({
            pluginId: input.pluginId,
            releaseVersion: current.release.ref.version,
            descriptor: clonePackageAssetDescriptor(current.release.packageAssetArchive),
        }),
    });
}

/**
 * A release-less intent is a daemon-claimed Collection writer pointer for a
 * bundled, development, or drop-in plugin. It carries Data authority only
 * (Collections and the plugin's own Account KV) and never selects release UI,
 * artifacts, or package assets.
 */
function readCurrentReleaseLessIntent(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    pluginId: string,
): Readonly<{
    availabilityCursor: number;
    intent: NonNullable<PluginAccountAvailabilityIntentReadProjection['response']['intent']>;
}> | null {
    const snapshot = state ? readProjectionForScope(state, scope) : null;
    const projections = snapshot ? state!.intentReadsByPluginId.get(pluginId) ?? [] : [];
    if (projections.length !== 1) return null;
    const { response } = projections[0]!;
    return response.intent?.pluginId === pluginId && response.intent.desiredVersion === null
        ? { availabilityCursor: response.availabilityCursor, intent: response.intent }
        : null;
}

function readCurrentCollectionContractAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    input: Readonly<{ pluginId: string; collectionId: string; ref?: PluginCollectionContractRefV1 }>,
    hostBundledUi: readonly PreparedBundledUiDeclaration[],
): PluginAccountAvailabilityCollectionContractAdmission {
    // A claim admits its current writer refs; a release admits its declared
    // refs (older retained reader refs stay with the server's resolver).
    const claimed = readCurrentReleaseLessIntent(state, scope, input.pluginId);
    let current: Readonly<{
        availabilityCursor: number;
        enabled: boolean;
        contracts: readonly PluginCollectionContractRefV1[];
        manifest?: PluginPortableReleaseManifestV1;
    }>;
    if (claimed) {
        current = {
            availabilityCursor: claimed.availabilityCursor,
            enabled: claimed.intent.enabled,
            contracts: claimed.intent.writableCollections,
        };
    } else {
        const release = readCurrentReleaseAdmission(state, scope, input.pluginId);
        if (release.kind !== 'available') {
            return Object.freeze({ kind: 'unavailable', code: release.code });
        }
        current = {
            availabilityCursor: release.availabilityCursor,
            enabled: release.intent.enabled,
            contracts: release.release.collectionContracts,
            manifest: release.release.normalizedManifest,
        };
    }
    if (!current.enabled) {
        return Object.freeze({ kind: 'unavailable', code: 'collection_not_current' });
    }
    const contracts = current.contracts;
    const candidates = contracts.filter((candidate) => (
        candidate.pluginId === input.pluginId
        && candidate.collectionId === input.collectionId
    ));
    if (candidates.length === 0) {
        return Object.freeze({ kind: 'unavailable', code: 'collection_not_current' });
    }
    if (candidates.length !== 1) {
        return Object.freeze({ kind: 'unavailable', code: 'collection_slot_ambiguous' });
    }
    // An app-bundled query uses the contract compiled with its reader. A newer
    // daemon writer is not evidence that this app understands those rows.
    // Data's exact-ref resolver owns compatibility, including retained readers.
    const bundle = readCurrentHostBundle(state, scope, hostBundledUi, input.pluginId);
    const compiled = bundle?.collectionContracts?.filter(ref => ref.collectionId === input.collectionId);
    const ref = input.ref ?? (bundle ? compiled?.length === 1 ? compiled[0] : undefined : candidates[0]);
    if (!ref) return Object.freeze({ kind: 'unavailable', code: 'collection_not_current' });
    if (ref.pluginId !== input.pluginId || ref.collectionId !== input.collectionId) {
        return Object.freeze({ kind: 'unavailable', code: 'collection_not_current' });
    }
    const manifest = bundle ? bundle.normalizedManifest : current.manifest;
    const sharedRowDestination = manifest?.contributes?.accountCollections?.find(
        declaration => declaration.id === ref.collectionId,
    )?.sharedRowDestination;
    // Data resolves compatibility and read/write access for this exact ref.
    // Availability never substitutes the current writer's digest for a caller.
    return Object.freeze({
        kind: 'available',
        availabilityCursor: current.availabilityCursor,
        ref: Object.freeze({ ...ref }),
        ...(sharedRowDestination === undefined ? {} : { sharedRowDestination }),
    });
}

function releaseRequiresAccountKv(manifest: PluginPortableReleaseManifestV1): boolean {
    return manifest.hostAccess.required.some(
        (request) => request.capability === 'storage.account',
    );
}

function readCurrentAccountDataCapabilityAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    input: Readonly<{ pluginId: string }>,
): PluginAccountAvailabilityDataCapabilityAdmission {
    const claimed = readCurrentReleaseLessIntent(state, scope, input.pluginId);
    if (claimed) {
        return claimed.intent.enabled && claimed.intent.writableCollections.length > 0
            ? Object.freeze({ kind: 'available', availabilityCursor: claimed.availabilityCursor })
            : Object.freeze({ kind: 'unavailable', code: 'account_data_not_current' });
    }
    const current = readCurrentReleaseAdmission(state, scope, input.pluginId);
    if (current.kind !== 'available') {
        const accountKv = readCurrentAccountKvCapabilityAdmission(state, scope, input);
        if (accountKv.kind === 'available') return accountKv;
        return Object.freeze({ kind: 'unavailable', code: current.code });
    }
    const accountKvDeclared = releaseRequiresAccountKv(current.release.normalizedManifest);
    if (
        !current.intent.enabled
        || (current.release.collectionContracts.length === 0 && !accountKvDeclared)
    ) {
        return Object.freeze({ kind: 'unavailable', code: 'account_data_not_current' });
    }
    return Object.freeze({
        kind: 'available',
        availabilityCursor: current.availabilityCursor,
    });
}

function readCurrentAccountKvCapabilityAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    input: Readonly<{ pluginId: string }>,
    hostBundledUi: readonly PreparedBundledUiDeclaration[] = [],
): PluginAccountAvailabilityAccountKvAdmission {
    // A daemon claim comes from the plugin's own admitted manifest, so it
    // admits that plugin's Account KV exactly as it admits its Collections.
    const claimed = readCurrentReleaseLessIntent(state, scope, input.pluginId);
    if (claimed) {
        return claimed.intent.enabled
            ? Object.freeze({ kind: 'available', availabilityCursor: claimed.availabilityCursor })
            : Object.freeze({ kind: 'unavailable', code: 'account_kv_not_current' });
    }
    const current = readCurrentReleaseAdmission(state, scope, input.pluginId);
    if (current.kind !== 'available') {
        const selected = readAccountExecutionSelection(state, scope, input.pluginId, true);
        if (selected.kind === 'available' && releaseRequiresAccountKv(selected.manifest)) {
            return Object.freeze({ kind: 'available', availabilityCursor: state!.snapshot.availabilityCursor });
        }
        return Object.freeze({ kind: 'unavailable', code: current.code });
    }
    const accountKvDeclared = releaseRequiresAccountKv(current.release.normalizedManifest);
    if (!current.intent.enabled || !accountKvDeclared) {
        return Object.freeze({ kind: 'unavailable', code: 'account_kv_not_current' });
    }
    return Object.freeze({
        kind: 'available',
        availabilityCursor: current.availabilityCursor,
    });
}

function readCurrentSettingsDeclarationAdmission(
    state: AvailabilityProjectionState | null,
    scope: ServerAccountScope,
    input: Readonly<{ pluginId: string }>,
): PluginAccountAvailabilitySettingsDeclarationAdmission {
    const current = readCurrentReleaseAdmission(state, scope, input.pluginId);
    if (current.kind === 'available') {
        return Object.freeze({
            kind: 'available',
            availabilityCursor: current.availabilityCursor,
            declaration: current.release.normalizedManifest,
        });
    }
    if (current.code === 'artifact_not_current') {
        const snapshot = readProjectionForScope(state, scope);
        const selected = readAccountExecutionSelection(state, scope, input.pluginId);
        if (snapshot && selected.kind === 'available' && selected.sourceCustody.kind === 'bundled_first_party') {
            return Object.freeze({
                kind: 'available',
                availabilityCursor: snapshot.availabilityCursor,
                declaration: selected.manifest,
            });
        }
    }
    return Object.freeze({ kind: 'unavailable', code: current.code });
}

type AvailabilityAccountUiProjection = Readonly<{
    bundles: readonly PreparedBundledUiDeclaration[];
    selections: ReturnType<typeof readAccountExecutionSelections>;
    model: PluginUiProjectionModel | null;
}>;

type AvailabilityDerivedProjection = Readonly<{
    materializations: PluginMachineMaterializationAdmission;
    installed: PluginAccountInstalledPluginsAdmission;
    accountUi: AvailabilityAccountUiProjection;
    uiInputs: PluginAccountUiProjectionInputs;
}>;

function retainUiMaterializations(previous: readonly PluginMachineMaterializationV1[] | undefined,
    next: readonly PluginMachineMaterializationV1[]): readonly PluginMachineMaterializationV1[] {
    // Inventory arrival order is not a UI fact. Match by the complete source
    // identity so insertion, removal and reordered reports keep peer rows.
    const preceding = new Map(previous?.map(row => [materializationLookupKey(row), row] as const));
    const rows = next.map(row => {
        const key = materializationLookupKey(row);
        const before = preceding.get(key);
        return { key, row: before && sameMaterializationRowUnclocked(before, row) ? before : row };
    }).sort((left, right) => compareCodeUnits(left.key, right.key)).map(({ row }) => row);
    return previous?.length === rows.length && rows.every((row, index) => row === previous[index])
        ? previous : Object.freeze(rows);
}

/** Reuse ingestion-owned declaration/model references; never compare manifests again here. */
function retainUiInstalledPlugins(previous: PluginAccountUiProjectionInputs['installedPlugins'],
    next: PluginAccountUiProjectionInputs['installedPlugins'],
    previousAdmission: PluginAccountUiProjectionInputs['installedPlugins']): PluginAccountUiProjectionInputs['installedPlugins'] {
    if (!next) return next;
    if (next === previousAdmission) return previous;
    const preceding = new Map(previous?.map(plugin => [plugin.pluginId, plugin] as const));
    const admitted = new Map(previousAdmission?.map(plugin => [plugin.pluginId, plugin] as const));
    const plugins = next.map(plugin => {
        const prior = preceding.get(plugin.pluginId);
        if (prior && admitted.get(plugin.pluginId) === plugin) return prior;
        const previousInstallations = new Map(prior?.installations.map(installation =>
            [materializationLookupKey(installation.materialization), installation] as const));
        const installations = plugin.installations.map(installation => {
            const key = materializationLookupKey(installation.materialization);
            const before = previousInstallations.get(key);
            const execution = before && sameReleaseClassification(before.execution, installation.execution)
                ? before.execution : installation.execution;
            const unchanged = before && sameMaterializationRowUnclocked(before.materialization, installation.materialization)
                && before.declaration === installation.declaration && before.contributorDeclaration === installation.contributorDeclaration
                && before.release === installation.release
                && before.declarationState === installation.declarationState && before.uiDeclarationState === installation.uiDeclarationState
                && before.uiModel === installation.uiModel && before.execution === execution;
            return { key, installation: unchanged ? before : installation };
        }).sort((left, right) => compareCodeUnits(left.key, right.key)).map(({ installation }) => installation);
        return prior?.installations.length === installations.length
            && installations.every((installation, rowIndex) => installation === prior.installations[rowIndex])
            ? prior : Object.freeze({ ...plugin, installations: Object.freeze(installations) });
    });
    return previous?.length === plugins.length && plugins.every((plugin, index) => plugin === previous[index])
        ? previous : Object.freeze(plugins);
}

/** Share unchanged family rows once, when this descriptive model is published. Rows are identity-bound (projection proofs), so each is kept or replaced whole, never rebuilt. */
function retainAccountUiProjectionRows(
    previous: PluginUiProjectionModel | null | undefined,
    next: PluginUiProjectionModel | null,
    scoped = false,
): PluginUiProjectionModel | null {
    if (!previous || !next) return next;
    const families: Record<string, unknown> = {};
    let allFamiliesSame = true;
    const nextKeys = Object.keys(next);
    for (let i = 0; i < nextKeys.length; i += 1) {
        const key = nextKeys[i]!;
        const value: unknown = (next as unknown as Readonly<Record<string, unknown>>)[key];
        const before: unknown = (previous as unknown as Readonly<Record<string, unknown>>)[key];
        if (value === before) {
            families[key] = before;
            continue;
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)
            || !before || typeof before !== 'object' || Array.isArray(before)) {
            const retained = retainIfEqual(before, value);
            families[key] = retained;
            if (retained !== before) allFamiliesSame = false;
            continue;
        }
        const previousRows = before as Readonly<Record<string, unknown>>;
        const nextRows = value as Readonly<Record<string, unknown>>;
        const rowKeys = Object.keys(nextRows);
        if (rowKeys.length === 0) {
            if (!scoped && Object.keys(previousRows).length === 0) {
                families[key] = before;
            } else {
                families[key] = value;
                allFamiliesSame = false;
            }
            continue;
        }
        const rows: Record<string, unknown> = {};
        let allRowsMatchBefore = !scoped;
        for (let j = 0; j < rowKeys.length; j += 1) {
            const id = rowKeys[j]!;
            const prevRow = previousRows[id];
            const retainedRow = retainIfEqual(prevRow, nextRows[id]);
            if (id === '__proto__') Object.defineProperty(rows, id, { value: retainedRow, enumerable: true, configurable: true, writable: true });
            else rows[id] = retainedRow;
            if (allRowsMatchBefore && (!Object.hasOwn(previousRows, id) || prevRow !== retainedRow)) {
                allRowsMatchBefore = false;
            }
        }
        if (allRowsMatchBefore && Object.keys(previousRows).length === rowKeys.length) {
            families[key] = before;
        } else {
            families[key] = Object.freeze(rows);
            allFamiliesSame = false;
        }
    }
    if (!scoped && allFamiliesSame && Object.keys(previous).length === nextKeys.length) {
        return previous;
    }
    return Object.freeze({ ...next, ...families }) as PluginUiProjectionModel;
}

type AvailabilityObservation = Readonly<{
    value: Readonly<{
        scope: ServerAccountScope;
        inventoryComplete: boolean;
        namedInventoryOnly: boolean;
        intentCensusIncomplete: boolean;
        retired: boolean;
        accountDeclarations: readonly (Pick<Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>,
            'manifest' | 'custodyId' | 'sourceCustody'> & Readonly<{ bundledExecutionReady: boolean }>)[];
        intentReads: readonly Readonly<{ pluginId: string; response: Omit<PluginAccountAvailabilityIntentReadProjection['response'], 'availabilityCursor'> }>[];
        materializations: readonly Omit<PluginMachineMaterializationV1, 'observedAt'>[];
        releases: readonly PluginReleaseFactsV1[];
        machines: readonly Readonly<{ serverIdentityId: string; machineId: string }>[];
        machineMaterializations: readonly Readonly<{ machineIndex: number;
            materializations: readonly Omit<PluginMachineMaterializationV1, 'observedAt'>[] }>[];
    }>;
    token: object;
}>;

type AvailabilityObservations = Readonly<{
    all: object;
    empty: AvailabilityObservation;
    byPluginId: ReadonlyMap<string, AvailabilityObservation>;
}>;

function accountDeclarationObservation(state: AvailabilityProjectionState,
    selected: AvailabilityAccountUiProjection['selections'][number]): AvailabilityObservation['value']['accountDeclarations'][number] {
    return Object.freeze({ manifest: selected.manifest, custodyId: selected.custodyId,
        sourceCustody: selected.sourceCustody,
        bundledExecutionReady: state.bundledUiByPluginId.get(selected.manifest.id)?.some(bundle => bundle.accountExecution !== null) ?? false });
}

/** Bundle acquisition changes Account declarations, never the already admitted Machine census. */
function deriveDeclarationAvailabilityObservations(state: AvailabilityProjectionState, pluginIds: ReadonlySet<string>,
    previousSelections: AvailabilityAccountUiProjection['selections'], selections: AvailabilityAccountUiProjection['selections'],
    previous: AvailabilityObservations): AvailabilityObservations {
    if (pluginIds.size === 0) return previous;
    const previousByPlugin = new Map<string, AvailabilityAccountUiProjection['selections'][number]>();
    for (const row of previousSelections) {
        if (pluginIds.has(row.manifest.id)) previousByPlugin.set(row.manifest.id, row);
    }
    const nextByPlugin = new Map<string, AvailabilityAccountUiProjection['selections'][number]>();
    for (const row of selections) {
        if (pluginIds.has(row.manifest.id)) nextByPlugin.set(row.manifest.id, row);
    }
    const affected = new Set<string>();
    const additionsByTarget = new Map<string, AvailabilityObservation['value']['accountDeclarations'][number][]>();
    for (const pluginId of pluginIds) {
        const before = previousByPlugin.get(pluginId);
        if (before) {
            affected.add(pluginId);
            for (const c of before.manifest.contributes.targetedPluginContributions) affected.add(c.target.pluginId);
        }
        const selected = nextByPlugin.get(pluginId);
        if (selected) {
            const declaration = accountDeclarationObservation(state, selected);
            const targetSet = new Set<string>([pluginId]);
            for (const c of selected.manifest.contributes.targetedPluginContributions) targetSet.add(c.target.pluginId);
            for (const target of targetSet) {
                affected.add(target);
                let list = additionsByTarget.get(target);
                if (!list) {
                    list = [];
                    additionsByTarget.set(target, list);
                }
                list.push(declaration);
            }
        }
    }
    const byPluginId = new Map(previous.byPluginId);
    let changed = false;
    for (const target of affected) {
        const prior = previous.byPluginId.get(target) ?? previous.empty;
        const additions = additionsByTarget.get(target);
        const accountDeclarations = Object.freeze([
            ...prior.value.accountDeclarations.filter(row => !pluginIds.has(row.manifest.id)),
            ...(additions ?? []),
        ].sort((left, right) => compareCodeUnits(left.manifest.id, right.manifest.id)));
        if (sameStrictJsonValue(prior.value.accountDeclarations, accountDeclarations)) continue;
        changed = true;
        if (accountDeclarations.length === 0 && !prior.value.retired && prior.value.intentReads.length === 0
            && prior.value.materializations.length === 0 && prior.value.releases.length === 0) {
            byPluginId.delete(target);
        } else {
            byPluginId.set(target, Object.freeze({ value: Object.freeze({ ...prior.value, accountDeclarations }), token: Object.freeze({}) }));
        }
    }
    return changed ? Object.freeze({ ...previous, all: Object.freeze({}), byPluginId }) : previous;
}

const unclockedMaterializationCache = new WeakMap<PluginMachineMaterializationV1, Omit<PluginMachineMaterializationV1, 'observedAt'>>();
const targetedMaterializationRowCache = new WeakMap<
    PluginMachineMaterializationV1,
    WeakMap<PluginPortableReleaseManifestV1, PluginMachineMaterializationV1>
>();
const unstampedIntentReadCache = new WeakMap<
    PluginAccountAvailabilityIntentReadProjection,
    Readonly<{ pluginId: string; response: Omit<PluginAccountAvailabilityIntentReadProjection['response'], 'availabilityCursor'> }>
>();

function readTargetedMaterializationRow(
    materialization: PluginMachineMaterializationV1,
    declaration: PluginPortableReleaseManifestV1,
): PluginMachineMaterializationV1 {
    if (materialization.declaredManifest === declaration) return materialization;
    if (Object.isFrozen(materialization)) {
        let byDecl = targetedMaterializationRowCache.get(materialization);
        const cached = byDecl?.get(declaration);
        if (cached) return cached;
        const row = Object.freeze({ ...materialization, declaredManifest: declaration });
        if (!byDecl) {
            byDecl = new WeakMap();
            targetedMaterializationRowCache.set(materialization, byDecl);
        }
        byDecl.set(declaration, row);
        return row;
    }
    return Object.freeze({ ...materialization, declaredManifest: declaration });
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        if (left[i] !== right[i]) return false;
    }
    return true;
}

function sameHostingCapability(
    left: PluginAccountAvailabilityIntentReadResponseV1['hostingCapability'],
    right: PluginAccountAvailabilityIntentReadResponseV1['hostingCapability'],
): boolean {
    if (left === right) return true;
    if (left.enabled !== right.enabled) return false;
    if (!left.enabled) return true;
    const rightEnabled = right as Extract<typeof right, { enabled: true }>;
    return left.maxArtifactBytes === rightEnabled.maxArtifactBytes
        && left.maxAccountBytes === rightEnabled.maxAccountBytes;
}

function sameAccountPluginIntent(
    left: PluginAccountAvailabilityIntentReadResponseV1['intent'],
    right: PluginAccountAvailabilityIntentReadResponseV1['intent'],
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    if (left.pluginId !== right.pluginId
        || left.desiredVersion !== right.desiredVersion
        || left.enabled !== right.enabled
        || left.offlineUiHosting !== right.offlineUiHosting
        || left.revision !== right.revision
        || left.writableCollections.length !== right.writableCollections.length) {
        return false;
    }
    if (left.projectScope !== right.projectScope) {
        if (!left.projectScope || !right.projectScope) return false;
        if (left.projectScope.kind !== right.projectScope.kind
            || !sameStringArray(left.projectScope.projectKeys, right.projectScope.projectKeys)) {
            return false;
        }
    }
    if (left.writableCollections !== right.writableCollections) {
        for (let i = 0; i < left.writableCollections.length; i += 1) {
            const a = left.writableCollections[i]!;
            const b = right.writableCollections[i]!;
            if (a === b) continue;
            if (a.pluginId !== b.pluginId
                || a.collectionId !== b.collectionId
                || a.schemaVersion !== b.schemaVersion
                || a.contractDigest !== b.contractDigest) {
                return false;
            }
        }
    }
    return true;
}

function sameReleaseClassification(
    left: PluginAccountAvailabilityReleaseClassificationV1 | undefined,
    right: PluginAccountAvailabilityReleaseClassificationV1,
): boolean {
    if (left === right) return true;
    if (!left) return false;
    if (left.serverIdentityId !== right.serverIdentityId
        || left.releaseContent !== right.releaseContent
        || left.accountReleaseChoice !== right.accountReleaseChoice
        || left.materializationRef.machineId !== right.materializationRef.machineId
        || left.materializationRef.materializationId !== right.materializationRef.materializationId
        || left.materializationRef.pluginId !== right.materializationRef.pluginId
        || left.validation.kind !== right.validation.kind) {
        return false;
    }
    if (left.validation.kind === 'rejected' && right.validation.kind === 'rejected') {
        return left.validation.reason === right.validation.reason;
    }
    return true;
}

function sameMaterializationRowUnclocked(
    left: Omit<PluginMachineMaterializationV1, 'observedAt'>,
    right: Omit<PluginMachineMaterializationV1, 'observedAt'>,
): boolean {
    if (left === right) return true;
    if (left.serverIdentityId !== right.serverIdentityId
        || left.machineId !== right.machineId
        || left.materializationId !== right.materializationId
        || left.pluginId !== right.pluginId
        || left.version !== right.version
        || left.sourceClass !== right.sourceClass
        || left.portableRelease !== right.portableRelease
        || left.enabled !== right.enabled
        || left.trustState !== right.trustState
        || left.archiveDigestSha256 !== right.archiveDigestSha256) {
        return false;
    }
    if (left.declaredManifest !== right.declaredManifest) {
        if (!left.declaredManifest || !right.declaredManifest
            || !sameStrictJsonValue(left.declaredManifest, right.declaredManifest)) {
            return false;
        }
    }
    if (left.declaredUiEntries !== right.declaredUiEntries) {
        if (!left.declaredUiEntries || !right.declaredUiEntries
            || !sameStrictJsonValue(left.declaredUiEntries, right.declaredUiEntries)) {
            return false;
        }
    }
    if (left.uiArtifacts !== right.uiArtifacts) {
        if (left.uiArtifacts.length !== right.uiArtifacts.length) return false;
        if (left.uiArtifacts.length > 0 && !sameStrictJsonValue(left.uiArtifacts, right.uiArtifacts)) return false;
    }
    return true;
}

function sameUnclockedMaterializationList(
    left: readonly Omit<PluginMachineMaterializationV1, 'observedAt'>[],
    right: readonly Omit<PluginMachineMaterializationV1, 'observedAt'>[],
): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        if (!sameMaterializationRowUnclocked(left[i]!, right[i]!)) return false;
    }
    return true;
}

function sameUnstampedIntentReadRow(
    left: Readonly<{ pluginId: string; response: Omit<PluginAccountAvailabilityIntentReadProjection['response'], 'availabilityCursor'> }>,
    right: Readonly<{ pluginId: string; response: Omit<PluginAccountAvailabilityIntentReadProjection['response'], 'availabilityCursor'> }>,
): boolean {
    if (left === right) return true;
    if (left.pluginId !== right.pluginId) return false;
    const a = left.response;
    const b = right.response;
    if (a === b) return true;
    if (a.release !== b.release
        || a.managedResourcesReviewed !== b.managedResourcesReviewed
        || a.uiArtifacts.length !== b.uiArtifacts.length
        || a.packageAssets.length !== b.packageAssets.length
        || !sameHostingCapability(a.hostingCapability, b.hostingCapability)
        || !sameAccountPluginIntent(a.intent, b.intent)) {
        return false;
    }
    if (a.currentDeclaration !== b.currentDeclaration) {
        if (!a.currentDeclaration || !b.currentDeclaration
            || a.currentDeclaration.declarationDigestSha256 !== b.currentDeclaration.declarationDigestSha256) {
            return false;
        }
    }
    if (a.uiArtifacts.length > 0 && a.uiArtifacts !== b.uiArtifacts
        && !sameStrictJsonValue(a.uiArtifacts, b.uiArtifacts)) return false;
    if (a.packageAssets.length > 0 && a.packageAssets !== b.packageAssets
        && !sameStrictJsonValue(a.packageAssets, b.packageAssets)) return false;
    if (a.machineDeclarations !== b.machineDeclarations
        && (!a.machineDeclarations || !b.machineDeclarations || !sameStrictJsonValue(a.machineDeclarations, b.machineDeclarations))) return false;
    if (a.declarationBodies !== b.declarationBodies
        && (!a.declarationBodies || !b.declarationBodies || !sameStrictJsonValue(a.declarationBodies, b.declarationBodies))) return false;
    if (a.managedResources !== b.managedResources
        && (!a.managedResources || !b.managedResources || !sameStrictJsonValue(a.managedResources, b.managedResources))) return false;
    return true;
}

function sameUnstampedIntentReadList(
    left: readonly Readonly<{ pluginId: string; response: Omit<PluginAccountAvailabilityIntentReadProjection['response'], 'availabilityCursor'> }>[],
    right: readonly Readonly<{ pluginId: string; response: Omit<PluginAccountAvailabilityIntentReadProjection['response'], 'availabilityCursor'> }>[],
): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        if (!sameUnstampedIntentReadRow(left[i]!, right[i]!)) return false;
    }
    return true;
}

function sameMachineMaterializationsUnclocked(
    left: AvailabilityObservation['value']['machineMaterializations'],
    right: AvailabilityObservation['value']['machineMaterializations'],
): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        const a = left[i]!;
        const b = right[i]!;
        if (a === b) continue;
        if (a.machineIndex !== b.machineIndex || !sameUnclockedMaterializationList(a.materializations, b.materializations)) return false;
    }
    return true;
}

function unclockMaterializationRow(row: PluginMachineMaterializationV1): Omit<PluginMachineMaterializationV1, 'observedAt'> {
    if (Object.isFrozen(row)) {
        const cached = unclockedMaterializationCache.get(row);
        if (cached) return cached;
        const { observedAt: _observedAt, ...facts } = row;
        const frozen = Object.freeze(facts);
        unclockedMaterializationCache.set(row, frozen);
        return frozen;
    }
    const { observedAt: _observedAt, ...facts } = row;
    return facts;
}

function unstampIntentReadRow(row: PluginAccountAvailabilityIntentReadProjection): Readonly<{
    pluginId: string;
    response: Omit<PluginAccountAvailabilityIntentReadProjection['response'], 'availabilityCursor'>;
}> {
    if (Object.isFrozen(row)) {
        const cached = unstampedIntentReadCache.get(row);
        if (cached) return cached;
        const { response: { availabilityCursor: _cursor, ...response }, ...rest } = row;
        const frozen = Object.freeze({ ...rest, response: Object.freeze(response) });
        unstampedIntentReadCache.set(row, frozen);
        return frozen;
    }
    const { response: { availabilityCursor: _cursor, ...response }, ...rest } = row;
    return Object.freeze({ ...rest, response: Object.freeze(response) });
}

function sameArrayElementsFast(left: readonly unknown[], right: readonly unknown[]): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        if (left[i] !== right[i]) return false;
    }
    return true;
}

function sameMachineMaterializationsFast(
    left: AvailabilityObservation['value']['machineMaterializations'],
    right: AvailabilityObservation['value']['machineMaterializations'],
): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        const a = left[i]!;
        const b = right[i]!;
        if (a === b) continue;
        if (a.machineIndex !== b.machineIndex || !sameArrayElementsFast(a.materializations, b.materializations)) return false;
    }
    return true;
}

function deriveAvailabilityObservations(state: AvailabilityProjectionState,
    accountSelections: AvailabilityAccountUiProjection['selections'], installed: PluginAccountInstalledPluginsAdmission,
    previous?: AvailabilityObservations,
    previousCursor?: number): AvailabilityObservations {
    const { snapshot } = state;
    const intents = state.intentReadsByPluginId;
    const materializations = indexAvailabilityRows(snapshot.materializations, row => row.pluginId);
    const targetedMaterializations = new Map<string, PluginMachineMaterializationV1[]>();
    const accountDeclarations = new Map<string, AvailabilityObservation['value']['accountDeclarations'][number][]>();
    for (const selected of accountSelections) {
        const declaration = accountDeclarationObservation(state, selected);
        const targets = new Set([selected.manifest.id,
            ...selected.manifest.contributes.targetedPluginContributions.map(contribution => contribution.target.pluginId)]);
        for (const target of targets) {
            const rows = accountDeclarations.get(target);
            if (rows) rows.push(declaration); else accountDeclarations.set(target, [declaration]);
        }
    }
    if (installed.kind === 'available') {
        for (let p = 0; p < installed.plugins.length; p += 1) {
            const installations = installed.plugins[p]!.installations;
            for (let i = 0; i < installations.length; i += 1) {
                const { materialization, contributorDeclaration: declaration } = installations[i]!;
                const targeted = declaration?.contributes.targetedPluginContributions;
                if (!targeted || targeted.length === 0) continue;
                let targets: Set<string> | undefined;
                for (let t = 0; t < targeted.length; t += 1) {
                    const target = targeted[t]!.target.pluginId;
                    if (target === materialization.pluginId) continue;
                    (targets ??= new Set()).add(target);
                }
                if (!targets) continue;
                // The observation carries the resolved declaration only as a change fact;
                // the Machine census and execution authority remain unchanged.
                const row = readTargetedMaterializationRow(materialization, declaration!);
                for (const target of targets) {
                    const rows = targetedMaterializations.get(target);
                    if (rows) rows.push(row); else targetedMaterializations.set(target, [row]);
                }
            }
        }
    }
    const releases = state.releasesByPluginId;
    const retired = new Set(state.retiredPluginIds);
    const sameAccountDeclarationRows = (
        left: readonly AvailabilityObservation['value']['accountDeclarations'][number][],
        right: readonly AvailabilityObservation['value']['accountDeclarations'][number][],
    ): boolean => {
        if (left === right) return true;
        if (left.length !== right.length) return false;
        for (let i = 0; i < left.length; i += 1) {
            const a = left[i]!;
            const b = right[i]!;
            if (a === b) continue;
            if (a.manifest !== b.manifest || a.custodyId !== b.custodyId || a.bundledExecutionReady !== b.bundledExecutionReady) return false;
            if (a.sourceCustody !== b.sourceCustody && !pluginSourceCustodyV1Equal(a.sourceCustody, b.sourceCustody)) return false;
        }
        return true;
    };
    const sameObservationValue = (left: AvailabilityObservation['value'], right: AvailabilityObservation['value']): boolean => {
        if (left === right) return true;
        if (left.retired !== right.retired
            || left.inventoryComplete !== right.inventoryComplete
            || left.namedInventoryOnly !== right.namedInventoryOnly
            || left.intentCensusIncomplete !== right.intentCensusIncomplete
            || left.scope.serverId !== right.scope.serverId
            || left.scope.accountId !== right.scope.accountId
            || left.accountDeclarations.length !== right.accountDeclarations.length
            || left.intentReads.length !== right.intentReads.length
            || left.materializations.length !== right.materializations.length
            || left.releases.length !== right.releases.length
            || left.machines.length !== right.machines.length
            || left.machineMaterializations.length !== right.machineMaterializations.length) return false;
        if (!sameAccountDeclarationRows(left.accountDeclarations, right.accountDeclarations)) {
            if (!sameStrictJsonValue(left.accountDeclarations, right.accountDeclarations)) return false;
        }
        if (!sameArrayElementsFast(left.machines, right.machines) && !sameStrictJsonValue(left.machines, right.machines)) return false;
        if (!sameArrayElementsFast(left.releases, right.releases) && !sameStrictJsonValue(left.releases, right.releases)) return false;
        if (!sameArrayElementsFast(left.intentReads, right.intentReads)
            && !sameUnstampedIntentReadList(left.intentReads, right.intentReads)
            && !sameStrictJsonValue(left.intentReads, right.intentReads)) return false;
        if (!sameArrayElementsFast(left.materializations, right.materializations)
            && !sameUnclockedMaterializationList(left.materializations, right.materializations)
            && !sameStrictJsonValue(left.materializations, right.materializations)) return false;
        if (!sameMachineMaterializationsFast(left.machineMaterializations, right.machineMaterializations)
            && !sameMachineMaterializationsUnclocked(left.machineMaterializations, right.machineMaterializations)
            && !sameStrictJsonValue(left.machineMaterializations, right.machineMaterializations)) return false;
        return true;
    };
    const observe = (value: AvailabilityObservation['value'], prior?: AvailabilityObservation): AvailabilityObservation =>
        prior && sameObservationValue(prior.value, value) ? prior : Object.freeze({ value, token: Object.freeze({}) });
    // A plugin's observation names only the facts that plugin's consumers present:
    // its own rows and contributors targeting it (observation time is a clock,
    // not a fact). Unrelated peer plugins' rows and clocks never wake it.
    const unclocked = (rows: readonly PluginMachineMaterializationV1[] | undefined) =>
        Object.freeze((rows ?? []).map(unclockMaterializationRow));
    // Every intent read is stamped with the Account-wide cursor it was read at. That stamp advances
    // for all plugins whenever anything in the Account changes, so it is a clock, not a plugin fact.
    const unstamped = (rows: readonly PluginAccountAvailabilityIntentReadProjection[] | undefined) =>
        Object.freeze((rows ?? []).map(unstampIntentReadRow));
    // Every plugin observes the same ordered Machine census. Only Machines
    // with that plugin's rows supply a plugin-specific observation.
    const machines = retainAvailabilityRows(previous?.empty.value.machines,
        Object.freeze(snapshot.snapshots.map(({ serverIdentityId, machineId }) => Object.freeze({ serverIdentityId, machineId }))),
        (left, right) => left.serverIdentityId === right.serverIdentityId && left.machineId === right.machineId);
    const byPluginAndMachine = new Map<string, Map<number, PluginMachineMaterializationV1[]>>();
    snapshot.snapshots.forEach((machine, machineIndex) => {
        for (const row of machine.materializations) {
            let byMachine = byPluginAndMachine.get(row.pluginId);
            if (!byMachine) { byMachine = new Map(); byPluginAndMachine.set(row.pluginId, byMachine); }
            const rows = byMachine.get(machineIndex);
            if (rows) rows.push(row);
            else byMachine.set(machineIndex, [row]);
        }
    });
    const empty = observe(Object.freeze({ scope: state.scope, inventoryComplete: snapshot.inventoryComplete !== false,
        namedInventoryOnly: state.namedInventoryOnly === true,
        intentCensusIncomplete: state.intentCensusIncomplete === true,
        retired: false, accountDeclarations: Object.freeze([]), intentReads: Object.freeze([]), materializations: Object.freeze([]),
        releases: Object.freeze([]), machines, machineMaterializations: Object.freeze([]) }), previous?.empty);
    const byPluginId = new Map<string, AvailabilityObservation>();
    for (const pluginId of new Set([...intents.keys(), ...materializations.keys(), ...targetedMaterializations.keys(),
        ...accountDeclarations.keys(), ...releases.keys(), ...retired])) {
        byPluginId.set(pluginId, observe(Object.freeze({ ...empty.value,
            retired: retired.has(pluginId),
            accountDeclarations: Object.freeze(accountDeclarations.get(pluginId) ?? []),
            intentReads: unstamped(intents.get(pluginId)),
            materializations: unclocked([...(materializations.get(pluginId) ?? []), ...(targetedMaterializations.get(pluginId) ?? [])]),
            releases: Object.freeze(releases.get(pluginId) ?? []),
            machineMaterializations: Object.freeze([...(byPluginAndMachine.get(pluginId) ?? [])].map(([machineIndex, rows]) =>
                Object.freeze({ machineIndex, materializations: unclocked(rows) }))),
        }), previous?.byPluginId.get(pluginId) ?? previous?.empty));
    }
    const unchanged = previousCursor === snapshot.availabilityCursor
        && previous?.empty === empty && previous.byPluginId.size === byPluginId.size
        && [...byPluginId].every(([pluginId, observation]) => previous.byPluginId.get(pluginId) === observation);
    return Object.freeze({ all: unchanged ? previous.all : Object.freeze({}), empty, byPluginId });
}

function sameAccountExecutionSelectionEntry(
    left: AvailabilityAccountUiProjection['selections'][number] | undefined,
    right: AvailabilityAccountUiProjection['selections'][number] | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    if (left.manifest !== right.manifest || left.custodyId !== right.custodyId || left.release !== right.release) {
        return false;
    }
    return left.sourceCustody === right.sourceCustody || pluginSourceCustodyV1Equal(left.sourceCustody, right.sourceCustody);
}

function mergeScopedBundlesCanonicalOrder(
    hostBundledUi: readonly PreparedBundledUiDeclaration[],
    previousBundles: readonly PreparedBundledUiDeclaration[],
    scopedPluginIds: ReadonlySet<string>,
    scopedBundles: readonly PreparedBundledUiDeclaration[],
): readonly PreparedBundledUiDeclaration[] {
    const activeByPluginId = new Map<string, PreparedBundledUiDeclaration>();
    for (const bundle of previousBundles) {
        if (!scopedPluginIds.has(bundle.pluginId)) activeByPluginId.set(bundle.pluginId, bundle);
    }
    for (const bundle of scopedBundles) activeByPluginId.set(bundle.pluginId, bundle);
    const merged: PreparedBundledUiDeclaration[] = [];
    for (const bundle of hostBundledUi) {
        const current = activeByPluginId.get(bundle.pluginId);
        if (current) {
            merged.push(current);
            activeByPluginId.delete(bundle.pluginId);
        }
    }
    for (const remaining of activeByPluginId.values()) merged.push(remaining);
    return merged;
}

function mergeScopedSelectionsCanonicalOrder(
    previousSelections: AvailabilityAccountUiProjection['selections'],
    scopedPluginIds: ReadonlySet<string>,
    scopedSelections: AvailabilityAccountUiProjection['selections'],
): AvailabilityAccountUiProjection['selections'] {
    return [
        ...previousSelections.filter(selected => !scopedPluginIds.has(selected.manifest.id)),
        ...scopedSelections,
    ].sort((left, right) => left.manifest.id < right.manifest.id ? -1 : left.manifest.id > right.manifest.id ? 1 : 0);
}

function deriveAccountUiProjection(input: Readonly<{
    scope: ServerAccountScope;
    hostBundledUi: readonly PreparedBundledUiDeclaration[];
}>, state: AvailabilityProjectionState, previous?: AvailabilityAccountUiProjection, pluginIds?: string | ReadonlySet<string>,
    previousState?: AvailabilityProjectionState): AvailabilityAccountUiProjection {
    let scopedPluginIds: ReadonlySet<string> | undefined = pluginIds === undefined
        ? undefined
        : typeof pluginIds === 'string' ? new Set([pluginIds]) : pluginIds;
    // Declaration fulfillment already names the changed input. Keep census admission
    // and sorting at snapshot publication; derive only the named plugin(s)' contribution rows.
    const candidates = scopedPluginIds === undefined
        ? input.hostBundledUi
        : [...scopedPluginIds].flatMap(id => state.bundledUiByPluginId.get(id) ?? []);
    const fullBundles = candidates.filter(bundle => readCurrentHostBundle(state, input.scope, candidates, bundle.pluginId));
    const fullSelections = scopedPluginIds === undefined
        ? readAccountExecutionSelections(state, input.scope, input.hostBundledUi, true)
        : [...scopedPluginIds].sort().flatMap(id => {
            const selected = readAccountExecutionSelection(state, input.scope, id, true);
            return selected.kind === 'available' ? [selected] : [];
        });
    let bundles = fullBundles;
    let selections = fullSelections;
    let allSelectionsForAgents = fullSelections;
    if (scopedPluginIds === undefined && previous) {
        const prevBundlesById = new Map<string, PreparedBundledUiDeclaration>();
        for (const bundle of previous.bundles) prevBundlesById.set(bundle.pluginId, bundle);
        const nextBundlesById = new Map<string, PreparedBundledUiDeclaration>();
        for (const bundle of fullBundles) nextBundlesById.set(bundle.pluginId, bundle);
        const prevSelectionsById = new Map<string, AvailabilityAccountUiProjection['selections'][number]>();
        for (const selected of previous.selections) prevSelectionsById.set(selected.manifest.id, selected);
        const nextSelectionsById = new Map<string, AvailabilityAccountUiProjection['selections'][number]>();
        for (const selected of fullSelections) nextSelectionsById.set(selected.manifest.id, selected);

        const changedIds = new Set<string>();
        for (const id of prevBundlesById.keys()) {
            if (prevBundlesById.get(id) !== nextBundlesById.get(id)) changedIds.add(id);
        }
        for (const id of nextBundlesById.keys()) {
            if (prevBundlesById.get(id) !== nextBundlesById.get(id)) changedIds.add(id);
        }
        for (const id of prevSelectionsById.keys()) {
            if (!sameAccountExecutionSelectionEntry(prevSelectionsById.get(id), nextSelectionsById.get(id))) changedIds.add(id);
        }
        for (const id of nextSelectionsById.keys()) {
            if (!sameAccountExecutionSelectionEntry(prevSelectionsById.get(id), nextSelectionsById.get(id))) changedIds.add(id);
        }
        if (previousState) {
            for (const selected of fullSelections) {
                const id = selected.manifest.id;
                if (changedIds.has(id)) continue;
                if (previousState.intentReadsByPluginId.get(id) === state.intentReadsByPluginId.get(id)) continue;
                const actionsList = selected.manifest.contributes.actions;
                if (!actionsList?.some(action => action.execution.target !== 'daemon')) continue;
                if (!selected.manifest.hostAccess.required.some(request => request.capability === 'storage.account')) continue;
                const prevKv = readCurrentAccountKvCapabilityAdmission(previousState, input.scope, { pluginId: id }, input.hostBundledUi);
                const nextKv = readCurrentAccountKvCapabilityAdmission(state, input.scope, { pluginId: id }, input.hostBundledUi);
                if (prevKv.kind !== nextKv.kind) changedIds.add(id);
            }
        }
        if (changedIds.size === 0) {
            return { bundles: previous.bundles, selections: previous.selections, model: previous.model };
        }
        if (previous.model !== null) {
            let agentsChanged = false;
            for (const id of changedIds) {
                const prevAgents = prevSelectionsById.get(id)?.manifest.contributes.agents;
                const nextAgents = nextSelectionsById.get(id)?.manifest.contributes.agents;
                if (prevAgents !== nextAgents) {
                    agentsChanged = true;
                    break;
                }
            }
            if (agentsChanged) {
                for (const selected of fullSelections) {
                    if ((selected.manifest.contributes.connectedAccountDescriptors?.length ?? 0) > 0) {
                        changedIds.add(selected.manifest.id);
                    }
                }
            }
            const totalIds = new Set<string>([...nextBundlesById.keys(), ...nextSelectionsById.keys()]);
            if (changedIds.size < totalIds.size) {
                scopedPluginIds = changedIds;
                bundles = fullBundles.filter(bundle => changedIds.has(bundle.pluginId));
                selections = fullSelections.filter(selected => changedIds.has(selected.manifest.id));
                allSelectionsForAgents = fullSelections;
            }
        }
    }
    const bundlesByPluginId = new Map<string, PreparedBundledUiDeclaration>();
    for (const bundle of bundles) {
        if (!bundlesByPluginId.has(bundle.pluginId)) bundlesByPluginId.set(bundle.pluginId, bundle);
    }
    const candidatesByPluginId = candidates === bundles ? bundlesByPluginId : new Map<string, PreparedBundledUiDeclaration>();
    if (candidatesByPluginId !== bundlesByPluginId) {
        for (const candidate of candidates) {
            if (!candidatesByPluginId.has(candidate.pluginId)) candidatesByPluginId.set(candidate.pluginId, candidate);
        }
    }
    const entries = Object.assign({}, ...bundles.map(bundle => bundle.entriesById),
        ...selections.map(selected => {
            const bundle = bundlesByPluginId.get(selected.manifest.id);
            // The declaration's static model has no occurrence. A Resource document
            // uses the current Account presentation occurrence for its entire inventory.
            const bindsDocument = selected.manifest.contributes.ui.renderers.some(renderer =>
                renderer.kind === 'declarative' && renderer.documentSource !== undefined);
            const declarations = selected.release || (bundle && bindsDocument) ? projectPluginPortableUiDeclarationsV1(
                selected.manifest, selected.release ? accountActionArtifactGraphs(selected, candidates) : bundle?.artifactGraphs,
                selected.custodyId,
            ) : bundle?.entriesById ?? {};
            return selected.release
                ? declarations
                : Object.fromEntries(Object.entries(declarations).filter(([id, entry]) => entry.contributionKind === 'uiRenderer'
                    || entry.contributionKind === 'translations'
                    || (bindsDocument && bundle?.entriesById[id] !== undefined
                        && (entry.contributionKind === 'surfacePlacement' || entry.contributionKind === 'settingsPage')
                        && entry.renderer?.kind === 'declarative' && entry.renderer.documentSource !== undefined)));
        }));
    const accountUiOrigins = new Map(selections.map(({ manifest, custodyId, sourceCustody }) => [manifest.id,
        Object.freeze({ ...input.scope, custodyId, sourceCustody }),
    ] as const));
    const subjectKinds: Record<string, PluginUiProjectionModel['subjectKindsById'][string]> = {};
    const machineRecipes: Record<string, PluginUiProjectionModel['machineRecipesById'][string]> = {};
    const machineSetupPresets: Record<string, PluginUiProjectionModel['machineSetupPresetsById'][string]> = {};
    const actions: Record<string, PluginUiActionProjection> = {};
    const resources: Record<string, PluginUiProjectionModel['resourcesById'][string]> = {};
    const daemonDocumentSources = new Map<string, Set<string>>();
    const workItems: Record<string, PluginUiProjectionModel['workItemsById'][string]> = {};
    const dragSources: Record<string, PluginUiProjectionModel['dragSourcesById'][string]> = {};
    const dropTargets: Record<string, PluginUiProjectionModel['dropTargetsById'][string]> = {};
    const connectedAccountDescriptors: Record<string, NonNullable<PluginUiProjectionModel['connectedAccountDescriptorsById']>[string]> = {};
    const accountProviderParsers: Record<string, NonNullable<PluginUiProjectionModel['accountProviderParsersById']>[string]> = {};
    let cachedAccountAgents: readonly ConnectedAccountAgentDeclarationV1[] | undefined;
    const readAccountAgents = () => {
        if (!cachedAccountAgents) {
            const named = allSelectionsForAgents.flatMap(({ manifest }) => (manifest.contributes.agents ?? []).map(agent => ({
                identity: { pluginId: manifest.id, localId: agent.id }, title: resolvePluginLocalizedStringV2Text(agent.title),
                providerRequirements: agent.providerRequirements,
                connectedAccounts: agent.connectedAccounts?.map(purpose => ({
                    service: qualifyPluginContributionReferenceV1(purpose.service, manifest.id),
                })),
            })));
            // A bundled plugin's presentation manifest names no Agents; its bundled Agent declaration does.
            const answeredPluginIds = new Set([...named.map(agent => agent.identity.pluginId),
                ...allSelectionsForAgents.flatMap(({ manifest, release }) => release ? [manifest.id] : [])]);
            cachedAccountAgents = [...named,
                ...BUNDLED_CONNECTED_ACCOUNT_AGENTS.filter(agent => !answeredPluginIds.has(agent.identity.pluginId))];
        }
        return cachedAccountAgents;
    };
    for (const selected of selections) {
        const { manifest, custodyId } = selected;
        const hostAccountOrigin = accountUiOrigins.get(manifest.id)!;
        for (const definition of manifest.contributes.subjectKinds) {
            const entry = projectPluginSubjectKindDeclarationV1({ pluginId: manifest.id, pluginVersion: manifest.version, definition });
            subjectKinds[entry.id] = Object.freeze({ ...entry, occurrenceId: custodyId });
        }
        for (const definition of manifest.contributes.machineRecipes ?? []) {
            const id = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: definition.id });
            machineRecipes[id] = Object.freeze({ id, pluginId: manifest.id, pluginVersion: manifest.version, definition });
        }
        for (const definition of manifest.contributes.machineSetupPresets ?? []) {
            const id = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: definition.id });
            machineSetupPresets[id] = Object.freeze({ id, pluginId: manifest.id, pluginVersion: manifest.version, definition });
        }
        const graphs = !selected.release
            ? (candidatesByPluginId.get(manifest.id)?.accountActionArtifactGraphs ?? [])
            : accountActionArtifactGraphs(selected, candidates);
        const releaseContributionIds = selected.release
            ? new Map(derivePluginAccountExecutionArtifactSlots(manifest.contributes)
                .filter(slot => slot.releaseContributionId !== slot.contributionId)
                .map(slot => [slot.contributionId, slot.releaseContributionId]))
            : undefined;
        let reactNativeGraphsBySlot: Map<string, Extract<PluginUiArtifactsManifestEntryV2, { tier: 'reactNative' }>[]> | undefined;
        const projectAccountArtifact = (contributionId: string, executable: Readonly<{ artifactId: string; exportName: string }>) => {
            reactNativeGraphsBySlot ??= indexReactNativeArtifactGraphsByArtifactAndExport(graphs);
            const matching = reactNativeGraphsBySlot.get(`${executable.artifactId}\u0000${executable.exportName}`);
            const graph = matching && matching.length === 1 ? matching[0] : undefined;
            const compatible = graph !== undefined && graph.tier === 'reactNative' && isPluginUiExecutableArtifactHostCompatibleV1(graph);
            if (graph) {
                const entry = projectPluginReactNativeArtifactEntryV1({ pluginId: manifest.id, pluginVersion: manifest.version,
                    contributionId, artifactId: graph.artifactId, artifact: graph, generatedOwnerKind: 'clientContribution',
                    artifactSelectionOwner: 'accountRelease', requiredHostMethods: [], exportName: executable.exportName,
                    runtime: Object.freeze({ decision: { state: compatible ? 'load' : 'blocked',
                        reason: compatible ? 'compatible' : 'generated_ui_host_api_mismatch',
                        diagnostics: compatible ? [] : ['generated_ui_host_api_mismatch'] },
                        ...(compatible ? { cacheKey: derivePluginReactNativeBundleCacheKey({ artifactDigest: graph.digest }),
                            cacheIdentity: { artifactDigest: graph.digest }, loadPolicy: { source: 'installedArtifact' } } : {}) }),
                });
                const id = entries[entry.id] ? accountClientArtifactBundleId(entry.id, graph.artifactId) : entry.id;
                entries[id] = Object.freeze({ ...entry, id, occurrenceId: custodyId, hostAccountOrigin });
            }
            return compatible;
        };
        const entities = projectAccountClientEntities({ manifest, hostAccountOrigin, projectArtifact: projectAccountArtifact });
        Object.assign(workItems, entities.workItemsById);
        Object.assign(dragSources, entities.dragSourcesById);
        Object.assign(dropTargets, entities.dropTargetsById);
        for (const definition of manifest.contributes.connectedAccountDescriptors ?? []) {
            const contributionId = `connectedAccountDescriptors/${definition.id}`;
            const releaseContributionId = releaseContributionIds?.get(contributionId);
            if (definition.authentication.account) {
                projectAccountArtifact(releaseContributionId ?? contributionId, definition.authentication.account);
            }
            connectedAccountDescriptors[buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: definition.id })] = Object.freeze({
                id: definition.id, pluginId: manifest.id, occurrenceId: custodyId, definition, hostAccountOrigin,
                ...(releaseContributionId ? { releaseContributionId } : {}),
                nativeLoginRequiredBy: resolveConnectedAccountNativeLoginConstraintsV1({ pluginId: manifest.id, localId: definition.id }, readAccountAgents()),
            });
        }
        for (const definition of manifest.contributes.providers ?? []) {
            if (!definition.accountParsers) continue;
            const contributionId = `providers/${definition.id}`;
            const releaseContributionId = releaseContributionIds?.get(contributionId);
            projectAccountArtifact(releaseContributionId ?? contributionId, definition.accountParsers);
            accountProviderParsers[buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: definition.id })] = Object.freeze({
                id: definition.id, pluginId: manifest.id, occurrenceId: custodyId, definition, hostAccountOrigin,
                ...(releaseContributionId ? { releaseContributionId } : {}),
            });
        }
        const packageAssetsById = new Map(selected.release?.packageAssetArchive?.resources.map(resource => [resource.resourceId, resource]));
        for (const resource of manifest.contributes.resources ?? []) {
            if (resource.source !== 'dynamic') {
                const descriptor = packageAssetsById.get(resource.id);
                resources[buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: resource.id })] = Object.freeze({
                    id: resource.id, pluginId: manifest.id, occurrenceId: custodyId, resourceKind: resource.kind,
                    path: resource.path, contentType: resource.contentType,
                    ...(descriptor ? { digest: descriptor.digestSha256 } : {}), hostAccountOrigin,
                });
                continue;
            }
            if (resource.execution?.target !== 'account') {
                let resourceIds = daemonDocumentSources.get(manifest.id);
                if (!resourceIds) daemonDocumentSources.set(manifest.id, resourceIds = new Set());
                resourceIds.add(resource.id);
                continue;
            }
            const contributionId = `resources/${resource.id}`;
            const releaseContributionId = releaseContributionIds?.get(contributionId);
            projectAccountArtifact(releaseContributionId ?? contributionId, resource.execution.account);
            resources[buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: resource.id })] = Object.freeze({
                id: resource.id, pluginId: manifest.id, occurrenceId: custodyId, resourceKind: resource.kind,
                scope: resource.scope, contentType: resource.contentType, execution: resource.execution,
                ...(resource.sessionInbox ? { sessionInbox: resource.sessionInbox } : {}),
                ...(releaseContributionId ? { releaseContributionId } : {}),
                hostAccountOrigin, accountResourceDeclaration: resource,
            });
        }
        let accountKvAdmission: ReturnType<typeof readCurrentAccountKvCapabilityAdmission> | undefined;
        const manifestBundledExecution = state.bundledUiByPluginId.get(manifest.id)?.[0]?.accountExecution;
        const designBuildSaveKey = buildQualifiedPluginContributionKey(DESIGN_BUILD_SAVE_ACTION_REF_V1);
        for (const action of manifest.contributes.actions ?? []) {
            if (action.execution.target === 'daemon') continue;
            const execution = action.execution;
            const compatible = projectAccountArtifact(action.id, execution.target === 'account' ? execution.account : execution.client);
            const requestedAccess = action.hostAccess ?? [];
            const requestedAccessSet = requestedAccess.length > 0 ? new Set(requestedAccess) : null;
            const optionalAccess = requestedAccessSet ? manifest.hostAccess.optional.filter(request => requestedAccessSet.has(request.id)) : [];
            const requiredAccess = requestedAccessSet ? manifest.hostAccess.required.filter(request => requestedAccessSet.has(request.id)) : [];
            const currentAccountKvAdmission = (accountKvAdmission ??= readCurrentAccountKvCapabilityAdmission(state, input.scope, { pluginId: manifest.id }, candidates));
            const key = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: action.id });
            actions[key] = Object.freeze({ id: action.id, pluginId: manifest.id,
                pluginVersion: manifest.version, occurrenceId: custodyId, title: action.title,
                ...(action.confirmVerb === undefined ? {} : { confirmVerb: action.confirmVerb }),
                ...(action.irreversible === undefined ? {} : { irreversible: action.irreversible }),
                ...(action.description ? { description: action.description } : {}),
                ...(action.icon ? { icon: action.icon } : {}),
                ...projectAccountActionInputHints(action),
                ...(action.secretInputPaths === undefined ? {} : { secretInputPaths: action.secretInputPaths }),
                scopes: action.scopes, surfaces: action.surfaces, execution,
                ...(action.sessionTarget ? { sessionTarget: action.sessionTarget } : {}),
                ...(action.widgetMetric ? { widgetMetric: action.widgetMetric } : {}),
                ...(action.workflowReading ? { workflowReading: action.workflowReading } : {}),
                ...(action.slash ? { slash: action.slash } : {}),
                placementBindings: action.placementBindings, dangerLevel: action.dangerLevel,
                ...(action.personOnly ? { personOnly: action.personOnly } : {}),
                ...(action.approvalScope === undefined ? {} : { approvalScope: action.approvalScope }),
                ...(action.confirmation ? { confirmation: action.confirmation } : {}),
                ...(action.confirmationWhen ? { confirmationWhen: action.confirmationWhen } : {}),
                available: compatible, hostAccountOrigin,
                ...(selected.release || manifestBundledExecution
                    ? { accountActionDeclaration: action } : {}),
                authorization: { generation: { targetGeneration: custodyId, desiredGeneration: custodyId, appliedGeneration: null },
                    resourceSelections: optionalAccess.map(request => ({ id: request.id, required: true })), scopedGrants: [],
                    serviceAvailability: [
                        ...requiredAccess.map(request => ({ id: request.id, required: true,
                            status: (request.capability === 'connectedAccounts'
                                || request.capability === 'network'
                                // The App's Built continuation reads images for its admitted Session.
                                || request.capability === 'sessions' && key === designBuildSaveKey
                                || request.capability === 'storage.account' && currentAccountKvAdmission.kind === 'available')
                                ? 'available' as const : 'unavailable' as const })),
                        ...optionalAccess.map(request => ({ id: request.id, required: true, status: 'unavailable' as const })),
                    ],
                    operatingSystemAuthorization: [] },
            });
        }
    }
    const withAccountOccurrence = <T extends Readonly<{ pluginId: string }>>(entry: T): T => {
        const hostAccountOrigin = accountUiOrigins.get(entry.pluginId);
        return hostAccountOrigin ? Object.freeze({ ...entry, occurrenceId: hostAccountOrigin.custodyId }) : entry;
    };
    // Normalization requires hosted descriptors to already carry their source
    // occurrence. Account custody owns that identity before remote guards run.
    for (const key of Object.keys(entries)) {
        const entry = entries[key];
        if (entry.contributionKind === 'hostedWeb' || entry.contributionKind === 'reactNativeBundle'
            || entry.contributionKind === 'searchProvider') {
            entries[key] = withAccountOccurrence(entry);
        }
    }
    const projection = normalizePluginInstalledUiDeclarations(entries);
    const withAccountSurfaceOrigin = <T extends Readonly<{ pluginId: string; renderer: Readonly<Record<string, unknown>> }>>(entry: T) => {
        const hostAccountOrigin = accountUiOrigins.get(entry.pluginId);
        return Object.freeze({ ...entry, hostSupplies: Object.freeze([]),
            ...(hostAccountOrigin ? { occurrenceId: hostAccountOrigin.custodyId, hostAccountOrigin } : {}),
            ...daemonDocumentSourceField(entry.renderer, daemonDocumentSources.get(entry.pluginId)) });
    };
    // An empty current declaration census still withdraws retained Machine
    // renderers. Keep its package rows when an update removes the last view.
    const model = bundles.length > 0 || Object.keys(entries).length > 0 || Object.keys(actions).length > 0 || Object.keys(resources).length > 0
        || Object.keys(connectedAccountDescriptors).length > 0 || Object.keys(workItems).length > 0
        || Object.keys(accountProviderParsers).length > 0
        || Object.keys(dragSources).length > 0 || Object.keys(dropTargets).length > 0
        || Object.keys(machineRecipes).length > 0 || Object.keys(machineSetupPresets).length > 0 ? Object.freeze({ ...projection,
        actionsById: Object.freeze(actions),
        subjectKindsById: Object.freeze(subjectKinds),
        machineRecipesById: Object.freeze(machineRecipes),
        machineSetupPresetsById: Object.freeze(machineSetupPresets),
        workItemsById: Object.freeze(workItems),
        dragSourcesById: Object.freeze(dragSources),
        dropTargetsById: Object.freeze(dropTargets),
        connectedAccountDescriptorsById: Object.freeze(connectedAccountDescriptors),
        accountProviderParsersById: Object.freeze(accountProviderParsers),
        resourcesById: Object.freeze(resources),
        searchProvidersById: Object.freeze(Object.fromEntries(Object.entries(projection.searchProvidersById).flatMap(([key, provider]) => {
            const action = actions[buildQualifiedPluginContributionKey(provider.action)];
            return action ? [[key, Object.freeze({ ...provider, occurrenceId: action.occurrenceId,
                hostAccountOrigin: action.hostAccountOrigin })]] : [];
        }))),
        mediaSourcesById: Object.freeze(Object.fromEntries(Object.entries(projection.mediaSourcesById).map(([key, source]) => {
            const hostAccountOrigin = accountUiOrigins.get(source.pluginId);
            const usesAccountActions = hostAccountOrigin && PLUGIN_MEDIA_SOURCE_ACTION_ROLES_V1.every(role =>
                actions[buildQualifiedPluginContributionKey({ pluginId: source.pluginId, localId: source.mediaSource[role] })]
                    ?.hostAccountOrigin === hostAccountOrigin);
            return [key, usesAccountActions
                ? Object.freeze({ ...source, occurrenceId: hostAccountOrigin.custodyId, hostAccountOrigin })
                : source];
        }))),
        surfacePlacementsById: Object.freeze(Object.fromEntries(Object.entries(projection.surfacePlacementsById)
            .map(([key, entry]) => [key, withAccountSurfaceOrigin(entry)]))),
        openableContentViewersById: Object.freeze(Object.fromEntries(Object.entries(projection.openableContentViewersById)
            .map(([key, entry]) => {
                const placement = projection.surfacePlacementsById[`surfacePlacement:${entry.pluginId}:${entry.destination.localId}`];
                const hostAccountOrigin = placement?.binding.targetKind === 'app' ? accountUiOrigins.get(entry.pluginId) : undefined;
                return [key, hostAccountOrigin ? Object.freeze({ ...entry, hostAccountOrigin }) : entry];
            }))),
        settingsPagesById: Object.freeze(Object.fromEntries(Object.entries(projection.settingsPagesById)
            .map(([key, entry]) => [key, withAccountSurfaceOrigin(entry)]))),
        installedPackagesById: Object.freeze({ ...Object.fromEntries(bundles.map(bundle => [bundle.pluginId, {
            id: bundle.pluginId, displayName: bundle.displayName,
            version: bundle.pluginVersion, enabled: true, source: { kind: 'bundled' as const, locator: bundle.packageName },
            ...(bundle.declaredExecution ? { declaredExecution: bundle.declaredExecution } : {}),
            ...projectInstalledActionPresentations(readBundledActionPresentations(bundle)),
        }])), ...Object.fromEntries(selections.filter(selected => (selected.release && selected.manifest.contributes.ui !== undefined)
            || selected.manifest.contributes.actions?.some(action => action.execution.target !== 'daemon')
            || selected.manifest.contributes.workItems?.length || selected.manifest.contributes.dragSources?.length
            || selected.manifest.contributes.dropTargets?.length
            || (selected.manifest.contributes.machineRecipes?.length ?? 0) > 0
            || (selected.manifest.contributes.machineSetupPresets?.length ?? 0) > 0
            || (selected.manifest.contributes.connectedAccountDescriptors?.length ?? 0) > 0
            || selected.manifest.contributes.resources?.some(resource => resource.source !== 'dynamic' || resource.execution?.target === 'account'))
            .map(selected => {
                const bundle = bundlesByPluginId.get(selected.manifest.id);
                return [selected.manifest.id, { id: selected.manifest.id,
                displayName: resolvePluginLocalizedStringV2Text(selected.manifest.displayName),
                version: selected.manifest.version, enabled: true, occurrenceId: selected.custodyId,
                ...((selected.manifest.contributes.resources ?? []).every(resource => resource.source !== 'dynamic'
                    || resource.execution?.target === 'account') ? { resourceDeclarationsComplete: true as const } : {}),
                source: selected.release ? { kind: 'archive', locator: selected.release.archiveDigestSha256 }
                    : { kind: 'bundled', locator: bundle!.packageName },
                ...(selected.release ? { declaredExecution: readManifestDeclaredExecution(selected.manifest) }
                    : bundle?.declaredExecution ? { declaredExecution: bundle.declaredExecution } : {}),
                ...projectInstalledActionPresentations(selected.release
                    ? selected.manifest.contributes.actions : readBundledActionPresentations(bundle)),
            }]; })) }),
    }) : null;
    const retained = retainAccountUiProjectionRows(previous?.model, model, scopedPluginIds !== undefined);
    const prepared = retained ? preparePluginUiProjectionOrigins(retained) : null;
    if (scopedPluginIds !== undefined && previous) {
        return {
            bundles: pluginIds === undefined ? fullBundles : mergeScopedBundlesCanonicalOrder(input.hostBundledUi, previous.bundles, scopedPluginIds, bundles),
            selections: pluginIds === undefined ? fullSelections : mergeScopedSelectionsCanonicalOrder(previous.selections, scopedPluginIds, selections),
            model: replaceAccountUiDeclarationSlice(previous.model, prepared, scopedPluginIds),
        };
    }
    return { bundles, selections, model: prepared };
}

/**
 * The release-less declaration identity an Event watcher on one Machine reads:
 * that Machine's claim when the plugin has Machine declarations, otherwise the
 * Account-current (legacy) declaration.
 */
function readReleaseLessDeclarationDigest(
    response: PluginAccountAvailabilityIntentReadResponseV1,
    machineId: string | undefined,
    machineInstallationId?: string,
): PluginUiArtifactDigestV1 | null {
    if (response.machineDeclarations !== undefined) {
        return response.machineDeclarations.find(entry => entry.machineId === machineId
            && (machineInstallationId === undefined || entry.machineInstallationId === machineInstallationId))
            ?.declaration.declarationDigestSha256 ?? null;
    }
    return response.currentDeclaration?.declarationDigestSha256 ?? null;
}

function needsEventDeclarationIntent(response: PluginAccountAvailabilityIntentReadResponseV1): boolean {
    return response.currentDeclaration === undefined && response.machineDeclarations === undefined;
}

function createBoundReader(input: Readonly<{
    scope: ServerAccountScope;
    readInitialFailure: (pluginId?: string) => ReturnType<ReturnType<typeof createPluginAccountAvailabilityInitialReadiness>['read']>;
    readState: () => AvailabilityProjectionState | null;
    subscribe: PluginAccountAvailabilityReader['subscribe'];
    hostBundledUi?: readonly PreparedBundledUiDeclaration[];
    readDerivedProjection: () => AvailabilityDerivedProjection | null;
    readUiProjectionInputs: () => PluginAccountUiProjectionInputs | null;
    readObservationSnapshot: (pluginId?: string) => object | null;
    loadExactMaterializations?: (pluginId: string, signal: AbortSignal) => Promise<ExactPluginMaterializations | null>;
    loadPluginAvailability?: (pluginId: string) => Promise<void>;
    ensureBundledDeclarations: (pluginIds: readonly string[]) => Promise<void>;
    ensureTargetDeclarations: (pluginId: string, targetedOnly: boolean) => Promise<void>;
    readTargetedDeclaration: (loader: BundledTargetedDeclarationLoader) => PluginHostBundledUiTargetedDeclaration | undefined;
    /** Content-addressed release-less declaration bodies held for this scope, admitted once. */
    readDeclarationBody: (digest: string) => PluginPortableReleaseManifestV1 | undefined;
    ensureDeclarationBodies: (pluginId: string, digests: readonly PluginUiArtifactDigestV1[]) => Promise<void>;
    loadEventDeclarationIntent?: (pluginId: string) => Promise<PluginAccountAvailabilityIntentReadResponseV1 | null>;
    notifyDeclarationChange: (pluginId: string) => void;
}>): PluginAccountAvailabilityReader {
    const exactMaterializations = new WeakMap<object, Map<string, readonly PluginMachineMaterializationV1[]>>();
    // Key exact reads to the held intent row. Account retirement or a new row
    // must resolve the currently admitted declaration again.
    const eventDeclarationIntents = new WeakMap<PluginAccountAvailabilityIntentReadResponseV1, PluginAccountAvailabilityIntentReadResponseV1>();
    const eventDeclarationIntentLoads = new WeakMap<PluginAccountAvailabilityIntentReadResponseV1, Promise<void>>();
    const readProjectedEventIntent = (pluginId: string) => {
        const state = input.readState();
        if (!state || !areServerAccountScopesEqual(state.scope, input.scope) || state.retiredPluginIds?.includes(pluginId)) return undefined;
        const reads = state.intentReadsByPluginId.get(pluginId);
        return reads?.length === 1 ? reads[0]!.response : undefined;
    };
    const readEventDeclarationIntent = (projected: PluginAccountAvailabilityIntentReadResponseV1) =>
        needsEventDeclarationIntent(projected) ? eventDeclarationIntents.get(projected) : projected;
    const ensureEventDeclarationIntent = async (pluginId: string, projected: PluginAccountAvailabilityIntentReadResponseV1) => {
        const load = input.loadEventDeclarationIntent;
        if (!load || readEventDeclarationIntent(projected)) return;
        const pending = eventDeclarationIntentLoads.get(projected);
        if (pending) return pending;
        const operation = load(pluginId).then(exact => {
            if (!exact || readProjectedEventIntent(pluginId) !== projected
                || exact.availabilityCursor < projected.availabilityCursor) return;
            eventDeclarationIntents.set(projected, exact);
            if (exact.intent?.enabled === true && exact.intent.desiredVersion === null
                && (exact.machineDeclarations?.some(entry => input.readDeclarationBody(entry.declaration.declarationDigestSha256))
                    || (exact.currentDeclaration && input.readDeclarationBody(exact.currentDeclaration.declarationDigestSha256)))) {
                input.notifyDeclarationChange(pluginId);
            }
        }).finally(() => eventDeclarationIntentLoads.delete(projected));
        eventDeclarationIntentLoads.set(projected, operation);
        await operation;
    };
    const readCurrentAccountIntent = (pluginId: string): PluginAccountPluginIntentV1 | null | undefined => {
        const state = input.readState();
        if (!state || !readProjectionForScope(state, input.scope) || state.retiredPluginIds?.includes(pluginId)
            || awaitsNamedInventory(state, pluginId)) return undefined;
        const reads = state.intentReadsByPluginId.get(pluginId) ?? [];
        if (reads.length > 1 || (reads.length === 0 && state.intentCensusIncomplete)) return undefined;
        return reads[0]?.response.intent ?? null;
    };
    const readBundledTargetedDeclaration = (state: AvailabilityProjectionState | null,
        targetPluginId: string, pluginId: string) => {
        const bundles = state?.bundledUiByPluginId.get(pluginId);
        const loader = bundles?.length === 1 ? bundles[0]?.loadTargetedDeclarations?.[targetPluginId] : undefined;
        const manifest = loader && input.readTargetedDeclaration(loader);
        if (!manifest || input.readInitialFailure(pluginId)) return null;
        // The build-owned slice describes the same immutable bundled version.
        // Its presentation selection proves custody without admitting execution.
        const selected = readAccountExecutionSelection(state, input.scope, pluginId, true);
        if (selected.kind !== 'available' || selected.release !== null) return null;
        return { manifest, custodyId: selected.custodyId, sourceCustody: selected.sourceCustody };
    };
    return Object.freeze({
        getObservationSnapshot: input.readObservationSnapshot,
        readExactMaterializations: async (pluginId, signal) => {
            const observation = input.readObservationSnapshot(pluginId);
            if (!observation || !input.loadExactMaterializations || signal.aborted) return [];
            const held = exactMaterializations.get(observation)?.get(pluginId);
            if (held) return held;
            const result = await input.loadExactMaterializations(pluginId, signal);
            if (!result || signal.aborted || observation !== input.readObservationSnapshot(pluginId)) return [];
            if (result.inventoryComplete) {
                const byPluginId = exactMaterializations.get(observation) ?? new Map();
                byPluginId.set(pluginId, result.rows);
                exactMaterializations.set(observation, byPluginId);
            }
            return result.rows;
        },
        readUiProjectionInputs: input.readUiProjectionInputs,
        readCurrentAccountIntent,
        readCurrentAccountEnablement: (pluginId: string) => {
            const intent = readCurrentAccountIntent(pluginId);
            return intent === undefined ? null : intent?.enabled ?? true;
        },
        readCurrentMachineEnablement: (pluginId, target) => {
            const snapshot = readProjectionForScope(input.readState(), input.scope);
            if (!snapshot || (target === null && snapshot.inventoryComplete === false)) return null;
            const rows = readPluginMachineMaterializations(snapshot.materializations, pluginId);
            const installations = target === null ? rows : rows.filter(row =>
                row.serverIdentityId === target.serverIdentityId && row.machineId === target.machineId);
            return installations.length === 0 ? null : installations.some(row => row.enabled);
        },
        readCurrentAccountExecution: (pluginId: string) => input.readInitialFailure(pluginId)
            ?? readAccountExecutionSelection(input.readState(), input.scope, pluginId),
        readCurrentAutomationEventContribution: (request) => {
            const response = readProjectedEventIntent(request.pluginId);
            if (response?.intent?.enabled !== true) return null;
            // Portable release facts already carry the exact selected declaration.
            // Release-less reads require the server's claim, never a local bundle.
            const declaration = response.intent.desiredVersion === null ? readEventDeclarationIntent(response) : undefined;
            const digest = declaration?.intent?.enabled === true && declaration.intent.desiredVersion === null
                ? readReleaseLessDeclarationDigest(declaration, request.machineId, request.machineInstallationId) : null;
            const manifest = response.intent.desiredVersion === null
                ? digest ? input.readDeclarationBody(digest) ?? null : null
                : response.release && response.intent.desiredVersion === response.release.ref.version ? response.release.normalizedManifest : null;
            if (manifest?.id !== request.pluginId || manifest.version !== request.version || !manifest.contributes.events) return null;
            return readAutomationEligibleEventContributionV1({ events: manifest.contributes.events,
                eventLocalId: request.eventLocalId, sourceContractVersion: request.sourceContractVersion });
        },
        ensureAutomationEventDeclarations: async ({ pluginId, machineId }) => {
            const response = readProjectedEventIntent(pluginId);
            if (response?.intent?.enabled !== true || response.intent.desiredVersion !== null) return;
            await ensureEventDeclarationIntent(pluginId, response);
            if (readProjectedEventIntent(pluginId) !== response) return;
            const declaration = readEventDeclarationIntent(response);
            if (declaration?.intent?.enabled !== true || declaration.intent.desiredVersion !== null) return;
            const digest = readReleaseLessDeclarationDigest(declaration, machineId);
            if (digest && !input.readDeclarationBody(digest)) await input.ensureDeclarationBodies(pluginId, [digest]);
        },
        ensureCurrentAccountExecution: async (pluginId: string) => {
            const read = () => input.readInitialFailure(pluginId) ?? readAccountExecutionSelection(input.readState(), input.scope, pluginId);
            let current = read();
            // An Account caller can be this plugin's first reader: demand its Availability, never only observe it.
            if (current.kind === 'unavailable' && current.code === 'account_availability_not_loaded' && input.loadPluginAvailability) {
                await input.loadPluginAvailability(pluginId);
                current = read();
            }
            if (current.kind === 'unavailable' && current.code === 'plugin_ui_declaration_pending') await input.ensureBundledDeclarations([pluginId]);
            return read();
        },
        ensureAccountTargetDeclarations: async (pluginId, options) => {
            if (readProjectionForScope(input.readState(), input.scope)) {
                await input.ensureTargetDeclarations(pluginId, options?.targetedOnly === true);
            }
        },
        readCurrentAccountTargetedDeclarations: targetPluginId => {
            const state = input.readState();
            const bundles = input.hostBundledUi ?? [];
            const full = readAccountExecutionSelections(state, input.scope, bundles);
            const available = new Set<string>();
            const declarations: TargetedContributionManifestDeclaration[] = [];
            for (const selection of full) {
                available.add(selection.manifest.id);
                if (selection.manifest.id === targetPluginId
                    || selection.manifest.contributes.targetedPluginContributions.some(
                        contribution => contribution.target.pluginId === targetPluginId,
                    )) {
                    declarations.push({
                        manifest: selection.manifest, occurrenceId: selection.custodyId, sourceCustody: selection.sourceCustody,
                    });
                }
            }
            for (const bundle of bundles) {
                if (available.has(bundle.pluginId)) continue;
                const selected = readBundledTargetedDeclaration(state, targetPluginId, bundle.pluginId);
                if (selected) {
                    declarations.push({ manifest: selected.manifest, occurrenceId: selected.custodyId,
                        sourceCustody: selected.sourceCustody });
                }
            }
            return declarations;
        },
        readCurrentAccountTargetedRendererSupplier: (targetPluginId, pluginId) => {
            const selected = readBundledTargetedDeclaration(input.readState(), targetPluginId, pluginId);
            const rendererEntriesById = selected?.manifest.rendererEntriesById;
            return selected && rendererEntriesById
                ? { custodyId: selected.custodyId, sourceCustody: selected.sourceCustody, rendererEntriesById }
                : null;
        },
        readCurrentAccountExecutionDeclarations: () => readAccountExecutionSelections(input.readState(), input.scope, input.hostBundledUi ?? []),
        readCurrentAccountExecutionCandidatePluginIds: ({ family }) => {
            const state = input.readState();
            if (!readProjectionForScope(state, input.scope)) return input.readInitialFailure() ?? { kind: 'unavailable',
                code: state ? 'account_availability_scope_mismatch' : 'account_availability_not_loaded' };
            if (state?.namedInventoryOnly) return MATERIALIZATION_ADMISSION_NOT_LOADED;
            const candidates = readDeclarationDemandCandidates(state, input.scope, input.hostBundledUi ?? [], family);
            return { kind: 'available', pluginIds: candidates.map(selection => selection.manifest.id) };
        },
        ensureCurrentAccountExecutionDeclarations: async ({ family }) => {
            const state = input.readState();
            if (!readProjectionForScope(state, input.scope)) return input.readInitialFailure() ?? { kind: 'unavailable',
                code: state ? 'account_availability_scope_mismatch' : 'account_availability_not_loaded' };
            if (state?.namedInventoryOnly) return MATERIALIZATION_ADMISSION_NOT_LOADED;
            const candidates = readDeclarationDemandCandidates(input.readState(), input.scope, input.hostBundledUi ?? [], family);
            await input.ensureBundledDeclarations(candidates.map(selection => selection.manifest.id));
            if (!readProjectionForScope(input.readState(), input.scope)) return { kind: 'unavailable', code: 'account_availability_scope_mismatch' };
            return { kind: 'available', declarations: readAccountExecutionSelections(input.readState(), input.scope, input.hostBundledUi ?? [])
                .filter(selection => (selection.manifest.contributes[family]?.length ?? 0) > 0) };
        },
        readAccountUiProjection: () => input.readDerivedProjection()?.accountUi.model ?? null,
        readCurrentArtifact: (slot, executionOrigin, daemonProjectionSelection) => input.readInitialFailure(slot.pluginId) ?? readCurrentArtifactAdmission(
            input.readState(),
            input.scope,
            slot,
            input.hostBundledUi,
            executionOrigin,
            daemonProjectionSelection,
        ),
        readCurrentHostedPublicationTarget: (slot) => readCurrentHostedPublicationAdmission(
            input.readState(),
            input.scope,
            slot,
        ),
        readCurrentHostedPackageAssetPublicationTarget: (packageAsset) => readCurrentHostedPackageAssetPublicationAdmission(
            input.readState(),
            input.scope,
            packageAsset,
        ),
        readCurrentPackageAsset: (packageAsset) => readCurrentPackageAssetAdmission(
            input.readState(),
            input.scope,
            packageAsset,
        ),
        readCurrentCollectionContract: (collection) => readCurrentCollectionContractAdmission(
            input.readState(),
            input.scope,
            collection,
            input.hostBundledUi ?? [],
        ),
        readCurrentAccountDataCapability: (plugin) => readCurrentAccountDataCapabilityAdmission(
            input.readState(),
            input.scope,
            plugin,
        ),
        readCurrentAccountKvCapability: (plugin) => readCurrentAccountKvCapabilityAdmission(
            input.readState(),
            input.scope,
            plugin,
            input.hostBundledUi,
        ),
        readCurrentSettingsDeclaration: (settings) => readCurrentSettingsDeclarationAdmission(
            input.readState(),
            input.scope,
            settings,
        ),
        readCurrentReleaseSelection: (selection) => readCurrentReleaseSelectionAdmission(
            input.readState(),
            input.scope,
            selection,
        ),
        readCurrentHostedArtifactAdministration: (selection) => readCurrentHostedArtifactAdministrationAdmission(
            input.readState(),
            input.scope,
            selection,
        ),
        classifyRelease: (materialization) => classifyMaterializationRelease(
            input.readState(),
            input.scope,
            materialization,
        ),
        readMaterializations: (pluginId) => {
            const state = input.readState();
            if (pluginId !== undefined && readProjectionForScope(state, input.scope) && awaitsNamedInventory(state, pluginId)) {
                return MATERIALIZATION_ADMISSION_NOT_LOADED;
            }
            return input.readDerivedProjection()?.materializations ?? readMaterializationAdmission(state, input.scope);
        },
        readInstalledPlugins: () => input.readDerivedProjection()?.installed
            ?? readInstalledPluginsAdmission(input.readState(), input.scope),
        subscribe: input.subscribe,
    });
}

/**
 * A cold invocation joins the Availability publisher for its plugin. Lazy
 * declarations still load through the same owner as mounted readers.
 */
export async function settlePluginAccountExecution(
    reader: PluginAccountAvailabilityReader,
    pluginId: string,
    signal: AbortSignal,
): Promise<PluginAccountExecutionAdmission | null> {
    if (signal.aborted) return null;
    const read = () => reader.readCurrentAccountExecution(pluginId);
    const isAwaitingCensus = (admission: PluginAccountExecutionAdmission) =>
        admission.kind === 'unavailable' && admission.code === 'account_availability_not_loaded';
    let admission = read();
    if (isAwaitingCensus(admission)) {
        const published = await new Promise<PluginAccountExecutionAdmission | null>(resolve => {
            const finish = (result: PluginAccountExecutionAdmission | null) => {
                unsubscribe();
                signal.removeEventListener('abort', abort);
                resolve(result);
            };
            const abort = () => finish(null);
            const observe = () => {
                const current = read();
                if (!isAwaitingCensus(current)) finish(current);
            };
            const unsubscribe = reader.subscribe(observe, pluginId);
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) abort();
            else observe();
        });
        if (!published || signal.aborted) return null;
        admission = published;
    }
    return admission.kind === 'unavailable' && admission.code === 'plugin_ui_declaration_pending'
        ? reader.ensureCurrentAccountExecution(pluginId) : admission;
}

/**
 * A fixed Account/realm projection reader for currentness/materialization
 * facts. Byte materialization and renderer containment remain with their
 * concrete producers; this reader has no URL or cache-source selection path.
 */
export function createPluginAccountAvailabilityReader(input: Readonly<{
    scope: ServerAccountScope;
    snapshot: PluginAccountAvailabilitySnapshot;
    hostBundledUi?: readonly PluginHostBundledUiDeclaration[];
}>): PluginAccountAvailabilityReader {
    const store = createPluginAccountAvailabilityReaderStore({ hostBundledUi: input.hostBundledUi });
    store.replace(input);
    return store.bind(input.scope);
}

/**
 * The live Account projection owner. Account-change consumers replace one
 * complete materialization snapshot and publishes its descriptive slices before
 * notifying readers. Operation policy remains a live read of this owner.
 */
export function createPluginAccountAvailabilityReaderStore(input: (Readonly<{
    hostBundledUi?: readonly PluginHostBundledUiDeclaration[];
    loadHostBundledUi?: never;
}> | Readonly<{
    hostBundledUi?: never;
    /** App-owned package facts are acquired before the first Account publication, not anonymous boot. */
    loadHostBundledUi: () => readonly PluginHostBundledUiDeclaration[];
}>) & Readonly<{
    /** Reads release-less declaration bodies by digest (admitted at that read) for a demanded plugin. */
    loadDeclarationBodies?: (scope: ServerAccountScope, pluginId: string, digests: readonly PluginUiArtifactDigestV1[])
        => Promise<readonly PluginAccountDeclarationBodyV1[]>;
    loadEventDeclarationIntent?: (scope: ServerAccountScope, pluginId: string)
        => Promise<PluginAccountAvailabilityIntentReadResponseV1 | null>;
    loadExactMaterializations?: (scope: ServerAccountScope, pluginId: string, signal: AbortSignal)
        => Promise<ExactPluginMaterializations | null>;
    /** One attempt of the Availability queue's exact read for this plugin. */
    loadPluginAvailability?: (scope: ServerAccountScope, pluginId: string) => Promise<void>;
}> = {}): PluginAccountAvailabilityReaderStore {
    let loadHostBundledUi = input.loadHostBundledUi;
    let hostBundledUi = loadHostBundledUi ? Object.freeze([]) : prepareBundledUiDeclarations(input.hostBundledUi ?? []);
    let bundledUiByPluginId = indexAvailabilityRows(hostBundledUi, bundle => bundle.pluginId);
    let state: AvailabilityProjectionState | null = null;
    // Content-addressed declaration bodies for the current scope: shared by every
    // Machine and intent read that names a digest, admitted once, kept across
    // publications of the same scope and dropped with it.
    let declarationBodies: Readonly<{ scope: ServerAccountScope; byDigest: Map<string, PluginPortableReleaseManifestV1> }> | null = null;
    const declarationBodyLoads = new Map<string, Promise<void>>();
    const initialReadiness = createPluginAccountAvailabilityInitialReadiness();
    let derived: AvailabilityDerivedProjection | null = null;
    let observations: AvailabilityObservations | undefined;
    let boundReader: Readonly<{ scope: ServerAccountScope; reader: PluginAccountAvailabilityReader }> | undefined;
    const getObservationSnapshot = (pluginId?: string): object | null => {
        const failure = initialReadiness.getSnapshot();
        if (failure) return failure;
        if (!state || !observations) return null;
        return pluginId === undefined ? observations.all
            : (observations.byPluginId.get(pluginId) ?? observations.empty).token;
    };
    const publish = (next: PluginAccountAvailabilityStoredProjection) => {
        if (loadHostBundledUi) {
            const acquired = prepareBundledUiDeclarations(loadHostBundledUi());
            const indexed = indexAvailabilityRows(acquired, bundle => bundle.pluginId);
            hostBundledUi = acquired;
            bundledUiByPluginId = indexed;
            loadHostBundledUi = undefined;
        }
        const sameScope = state !== null && areServerAccountScopesEqual(state.scope, next.scope);
        const sameCoverage = sameScope && state!.namedInventoryOnly === next.namedInventoryOnly;
        const sameIntentReads = sameScope && state!.snapshot.intentReads === next.snapshot.intentReads;
        const sameIntentFacts = sameIntentReads || (sameScope && sameUnstampedIntentReadList(state!.snapshot.intentReads, next.snapshot.intentReads));
        const sameRetirements = sameScope && sameStringArray(state!.retiredPluginIds ?? [], next.retiredPluginIds ?? []);
        if (declarationBodies && !areServerAccountScopesEqual(declarationBodies.scope, next.scope)) declarationBodies = null;
        if (sameCoverage && state!.snapshot.availabilityCursor === next.snapshot.availabilityCursor
            && state!.intentCensusIncomplete === next.intentCensusIncomplete
            && state!.snapshot.inventoryComplete === next.snapshot.inventoryComplete
            && sameIntentReads
            && state!.snapshot.materializations === next.snapshot.materializations
            && state!.snapshot.snapshots === next.snapshot.snapshots
            && state!.snapshot.releases === next.snapshot.releases
            && sameStringArray(state!.stalePluginIds, next.stalePluginIds)
            && sameRetirements) return false;
        const nextState = Object.freeze({ ...next,
            bundledUiByPluginId,
            intentReadsByPluginId: sameIntentReads
                ? state!.intentReadsByPluginId : indexAvailabilityRows(next.snapshot.intentReads, row => row.pluginId),
            materializationsByIdentity: sameScope && state!.snapshot.materializations === next.snapshot.materializations
                ? state!.materializationsByIdentity : indexMaterializations(next.snapshot),
            releasesByPluginId: sameScope && state!.snapshot.releases === next.snapshot.releases
                ? state!.releasesByPluginId : indexAvailabilityRows(next.snapshot.releases ?? [], row => row.ref.pluginId),
        });
        const rawAdmitted = readMaterializationAdmission(nextState, nextState.scope);
        const prevAdmitted = sameScope ? derived?.materializations : undefined;
        const admitted = prevAdmitted && prevAdmitted.kind === 'available' && rawAdmitted.kind === 'available'
            && prevAdmitted.availabilityCursor !== rawAdmitted.availabilityCursor
            ? rawAdmitted
            : retainIfEqual(prevAdmitted, rawAdmitted);
        // Machine facts and the census cursor publish independently of Account UI declarations.
        const accountUi = derived && sameCoverage && sameIntentFacts && sameRetirements && state!.bundledUiByPluginId === bundledUiByPluginId
            ? derived.accountUi
            : deriveAccountUiProjection({ scope: nextState.scope, hostBundledUi }, nextState, sameScope ? derived?.accountUi : undefined, undefined, sameScope ? state! : undefined);
        const nextProjection = {
            materializations: admitted,
            installed: readInstalledPluginsAdmission(nextState, nextState.scope, admitted,
                sameScope && derived ? { state: state!, installed: derived.installed } : undefined),
            accountUi,
        };
        const previousInputs = sameScope ? derived?.uiInputs : undefined;
        const materializations = retainUiMaterializations(previousInputs?.materializations,
            nextProjection.materializations.kind === 'available' ? nextProjection.materializations.materializations : []);
        const installedPlugins = retainUiInstalledPlugins(previousInputs?.installedPlugins,
            nextProjection.installed.kind === 'available' ? nextProjection.installed.plugins : undefined,
            sameScope && derived?.installed.kind === 'available' ? derived.installed.plugins : undefined);
        const accountUiProjection = nextProjection.accountUi.model;
        const nextObservations = deriveAvailabilityObservations(nextState, nextProjection.accountUi.selections, nextProjection.installed,
            sameScope ? observations : undefined,
            state?.snapshot.availabilityCursor);
        const reportedMachines = nextObservations.empty.value.machines;
        const uiInputs = previousInputs && previousInputs.materializations === materializations
            && previousInputs.installedPlugins === installedPlugins && previousInputs.accountUiProjection === accountUiProjection
            && previousInputs.reportedMachines === reportedMachines
            && state!.snapshot.inventoryComplete === nextState.snapshot.inventoryComplete
            && sameCoverage && sameRetirements
            ? previousInputs : Object.freeze({ materializations, installedPlugins, reportedMachines, accountUiProjection,
                ...(next.namedInventoryOnly ? { namedInventoryOnly: true as const } : {}) });
        const nextDerived = Object.freeze({ ...nextProjection, uiInputs });
        state = nextState;
        const initialFailure = initialReadiness.getSnapshot();
        if (initialFailure && nextState.intentCensusIncomplete && areServerAccountScopesEqual(initialFailure.scope, nextState.scope)) {
            initialReadiness.fail(initialFailure, uiInputs);
        } else initialReadiness.clear();
        derived = nextDerived;
        observations = nextObservations;
        return true;
    };
    const publishDeclarations = (pluginIds: ReadonlySet<string>) => {
        if (!state || !derived || !observations || pluginIds.size === 0) return false;
        const nextState = Object.freeze({ ...state, bundledUiByPluginId });
        let installed = derived.installed;
        let installedPlugins = derived.uiInputs.installedPlugins;
        if (installed.kind === 'available') {
            const updatedByPluginId = new Map<string, typeof installed.plugins[number]>();
            for (const prior of installed.plugins) {
                if (!pluginIds.has(prior.pluginId)) continue;
                const updated = readInstalledPluginRows(nextState, nextState.scope,
                    prior.installations.map(installation => installation.materialization), [prior])[0]!;
                if (updated !== prior) updatedByPluginId.set(prior.pluginId, updated);
            }
            if (updatedByPluginId.size > 0) {
                installed = Object.freeze({ ...installed,
                    plugins: Object.freeze(installed.plugins.map(plugin => updatedByPluginId.get(plugin.pluginId) ?? plugin)) });
                // UI rows can predate a clock-only census update. Match only each
                // changed group's canonical identities, preserving its existing UI order.
                installedPlugins = installedPlugins && Object.freeze(installedPlugins.map(plugin => {
                    const updated = updatedByPluginId.get(plugin.pluginId);
                    if (!updated) return plugin;
                    const installations = new Map(updated.installations.map(installation =>
                        [materializationLookupKey(installation.materialization), installation] as const));
                    return Object.freeze({ ...plugin, installations: Object.freeze(plugin.installations.map(installation =>
                        installations.get(materializationLookupKey(installation.materialization))!)) });
                }));
            }
        }
        const accountUi = deriveAccountUiProjection({ scope: nextState.scope, hostBundledUi }, nextState, derived.accountUi, pluginIds);
        const uiInputs = installedPlugins === derived.uiInputs.installedPlugins && accountUi.model === derived.uiInputs.accountUiProjection
            ? derived.uiInputs : Object.freeze({ ...derived.uiInputs, installedPlugins, accountUiProjection: accountUi.model });
        const nextObservations = deriveDeclarationAvailabilityObservations(nextState, pluginIds,
            derived.accountUi.selections, accountUi.selections, observations);
        const changed = uiInputs !== derived.uiInputs || nextObservations !== observations;
        state = nextState;
        derived = Object.freeze({ ...derived, installed, accountUi, uiInputs });
        observations = nextObservations;
        const initialFailure = initialReadiness.getSnapshot();
        if (initialFailure && nextState.intentCensusIncomplete && areServerAccountScopesEqual(initialFailure.scope, nextState.scope)) {
            initialReadiness.fail(initialFailure, uiInputs);
        }
        return changed;
    };
    const listeners = new Set<() => void>();
    const pluginListeners = new Set<{
        listener: () => void;
        readSnapshot: () => object | null;
        snapshot: object | null;
    }>();
    const notify = () => {
        // Publication owns the lifecycle signal. Cursor-only Account updates do
        // not invalidate a plugin whose observed authority is unchanged.
        for (const subscription of pluginListeners) {
            const snapshot = subscription.readSnapshot();
            if (snapshot === subscription.snapshot) continue;
            subscription.snapshot = snapshot;
            subscription.listener();
        }
        for (const listener of listeners) listener();
    };
    const subscribe = (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    };
    const declarationLoads = new Map<string, Promise<PreparedBundledUiDeclaration | undefined>>();
    const loadBundledDeclaration = (pluginId: string): Promise<PreparedBundledUiDeclaration | undefined> => {
        const candidates = bundledUiByPluginId.get(pluginId);
        const bundle = candidates?.length === 1 ? candidates[0] : undefined;
        if (!bundle?.loadDeclaration || bundle.normalizedManifest) return Promise.resolve(undefined);
        const pending = declarationLoads.get(pluginId);
        if (pending) return pending;
        const operation = Promise.resolve().then(() => bundle.loadDeclaration!()).then(declaration => {
            if (declaration.pluginId !== bundle.pluginId || declaration.pluginVersion !== bundle.pluginVersion
                || declaration.packageName !== bundle.packageName || declaration.normalizedManifest?.id !== bundle.pluginId
                || declaration.normalizedManifest.version !== bundle.pluginVersion) {
                throw Object.assign(new Error('Bundled Plugin UI declaration identity mismatch'), { code: 'plugin_ui_declaration_invalid' });
            }
            return prepareBundledUiDeclarations([declaration])[0]!;
        }).catch(error => {
            declarationLoads.delete(pluginId);
            logPluginSurfaceDiagnostic({ pluginId, contributionId: null, surfaceId: null }, {
                kind: 'bundled_declaration_unavailable',
                failureDiagnostic: readActionOutputDiagnostic(withActionFailureCauseDiagnostic({}, error, 'plugin_ui.bundled_declaration')),
            });
            throw error;
        });
        declarationLoads.set(pluginId, operation);
        return operation;
    };
    const ensureBundledDeclarations = async (pluginIds: readonly string[]): Promise<void> => {
        // A catalog demand consumes the whole set. Keep acquisition shared, but
        // publish once when that set settles instead of re-rendering on every asset arrival.
        const declarations = await Promise.allSettled(pluginIds.map(loadBundledDeclaration));
        const replacementsByPrevious = new Map<PreparedBundledUiDeclaration, PreparedBundledUiDeclaration>();
        const loadedPluginIds = new Set<string>();
        let nextBundledUiByPluginId: Map<string, readonly PreparedBundledUiDeclaration[]> | null = null;
        for (const result of declarations) {
            if (result.status !== 'fulfilled' || !result.value) continue;
            const prepared = result.value;
            declarationLoads.delete(prepared.pluginId);
            const bundle = (nextBundledUiByPluginId ?? bundledUiByPluginId).get(prepared.pluginId)?.[0];
            // An overlapping individual or catalog demand may already have published this load.
            if (bundle?.normalizedManifest) continue;
            if (bundle) replacementsByPrevious.set(bundle, prepared);
            nextBundledUiByPluginId ??= new Map(bundledUiByPluginId);
            nextBundledUiByPluginId.set(prepared.pluginId, Object.freeze([prepared]));
            loadedPluginIds.add(prepared.pluginId);
        }
        let changed = false;
        if (loadedPluginIds.size > 0) {
            if (replacementsByPrevious.size > 0) {
                hostBundledUi = Object.freeze(hostBundledUi.map(current => replacementsByPrevious.get(current) ?? current));
            }
            if (nextBundledUiByPluginId) {
                bundledUiByPluginId = nextBundledUiByPluginId;
            }
            changed = publishDeclarations(loadedPluginIds);
        }
        if (changed) notify();
        const failure = declarations.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
    };
    const readDeclarationBody = (scope: ServerAccountScope, digest: string) => declarationBodies
        && areServerAccountScopesEqual(declarationBodies.scope, scope) ? declarationBodies.byDigest.get(digest) : undefined;
    const notifyDeclarationChange = (pluginId: string) => {
        if (!observations) return;
        const prior = observations.byPluginId.get(pluginId);
        observations = Object.freeze({ ...observations, all: Object.freeze({}),
            byPluginId: prior ? new Map(observations.byPluginId).set(pluginId, Object.freeze({ ...prior, token: Object.freeze({}) }))
                : observations.byPluginId });
        notify();
    };
    /** Reads only digests this scope does not hold; one in-flight read per digest. */
    const ensureDeclarationBodies = async (scope: ServerAccountScope, pluginId: string, digests: readonly PluginUiArtifactDigestV1[]) => {
        const load = input.loadDeclarationBodies;
        if (!load) return;
        const key = (digest: string) => `${scope.serverId}\0${scope.accountId}\0${digest}`;
        const missing = [...new Set(digests)].filter(digest => !readDeclarationBody(scope, digest));
        const pending = missing.flatMap(digest => declarationBodyLoads.get(key(digest)) ?? []);
        const started = missing.filter(digest => !declarationBodyLoads.has(key(digest)));
        if (started.length > 0) {
            const operation = load(scope, pluginId, started).then(bodies => {
                if (!state || !areServerAccountScopesEqual(state.scope, scope)) return;
                if (!declarationBodies || !areServerAccountScopesEqual(declarationBodies.scope, scope)) {
                    declarationBodies = Object.freeze({ scope, byDigest: new Map() });
                }
                let added = false;
                for (const body of bodies) {
                    if (declarationBodies.byDigest.has(body.declarationDigestSha256)) continue;
                    declarationBodies.byDigest.set(body.declarationDigestSha256, freezeDeepDeclaration(body.manifest));
                    added = true;
                }
                if (added) notifyDeclarationChange(pluginId);
            }).finally(() => { for (const digest of started) declarationBodyLoads.delete(key(digest)); });
            for (const digest of started) declarationBodyLoads.set(key(digest), operation);
            pending.push(operation);
        }
        await Promise.all(pending);
    };
    const targetedDeclarationLoads = new WeakMap<BundledTargetedDeclarationLoader, Readonly<{
        ready: Promise<void>;
        manifest?: PluginHostBundledUiTargetedDeclaration;
    }>>();
    const loadTargetedDeclaration = (bundle: PreparedBundledUiDeclaration, targetPluginId: string,
        loader: BundledTargetedDeclarationLoader): Promise<void> => {
        const held = targetedDeclarationLoads.get(loader);
        if (held) return held.ready;
        const ready = Promise.resolve().then(loader).then(manifest => {
            if (manifest.id !== bundle.pluginId || manifest.contributes.targetedPluginContributions.some(
                row => row.target.pluginId !== targetPluginId)) {
                throw Object.assign(new Error('Bundled Plugin UI targeted declaration identity mismatch'), { code: 'plugin_ui_declaration_invalid' });
            }
            targetedDeclarationLoads.set(loader, { ready, manifest: freezeDeepDeclaration(manifest) });
        }).catch(error => {
            targetedDeclarationLoads.delete(loader);
            logPluginSurfaceDiagnostic({ pluginId: bundle.pluginId, contributionId: null, surfaceId: null }, {
                kind: 'bundled_declaration_unavailable',
                failureDiagnostic: readActionOutputDiagnostic(withActionFailureCauseDiagnostic({}, error, 'plugin_ui.bundled_declaration')),
            });
            throw error;
        });
        targetedDeclarationLoads.set(loader, { ready });
        return ready;
    };
    const ensureTargetDeclarations = async (pluginId: string, targetedOnly: boolean) => {
        const full: string[] = [];
        const targeted: Promise<void>[] = [];
        for (const bundle of hostBundledUi) {
            const suppliesTarget = bundle.targetedPluginIds?.includes(pluginId) === true;
            const ownsTarget = bundle.pluginId === pluginId
                && (!targetedOnly || bundle.declaredExecution?.contributionPoints !== false);
            if (!ownsTarget && !suppliesTarget) continue;
            const current = state && readAccountExecutionSelection(state, state.scope, bundle.pluginId);
            if (current?.kind !== 'unavailable' || current.code !== 'plugin_ui_declaration_pending') continue;
            const loader = targetedOnly ? bundle.loadTargetedDeclarations?.[pluginId] : undefined;
            if (loader) targeted.push(loadTargetedDeclaration(bundle, pluginId, loader));
            else full.push(bundle.pluginId);
        }
        await Promise.all([ensureBundledDeclarations(full), ...targeted]);
    };
    return Object.freeze({
        fail: (failure) => {
            if (state && areServerAccountScopesEqual(state.scope, failure.scope) && !state.intentCensusIncomplete) return;
            if (initialReadiness.fail(failure, state && areServerAccountScopesEqual(state.scope, failure.scope)
                ? derived?.uiInputs : undefined)) notify();
        },
        replace: (input) => {
            const previous = state;
            const canMerge = previous !== null && areServerAccountScopesEqual(previous.scope, input.scope);
            const namedInventoryOnly = input.pluginIds !== undefined && (!canMerge || previous.namedInventoryOnly === true);
            const incoming = snapshotPluginAccountAvailabilitySnapshot(input.snapshot, canMerge ? previous.snapshot : undefined);
            const replacedMachineKeys = new Set(incoming.snapshots.map((entry) => `${entry.serverIdentityId}\0${entry.machineId}`));
            const retainedSnapshots = canMerge && incoming.inventoryComplete === false
                ? previous.snapshot.snapshots.filter((entry) => !replacedMachineKeys.has(`${entry.serverIdentityId}\0${entry.machineId}`))
                : [];
            const retainedMaterializations = canMerge && incoming.inventoryComplete === false
                ? previous.snapshot.materializations.filter((entry) => !replacedMachineKeys.has(`${entry.serverIdentityId}\0${entry.machineId}`))
                : [];
            const retainedReleases = canMerge && incoming.inventoryComplete === false
                ? (previous.snapshot.releases ?? []).filter(release => retainedMaterializations.some(
                    materialization => isExactPluginMachineMaterializationReleaseCorrespondenceV1(materialization, release),
                )) : [];
            const inventory = input.pluginIds
                ? mergeNamedPluginInventory(canMerge ? previous.snapshot : null, incoming, new Set(input.pluginIds))
                : Object.freeze({
                    snapshots: [...retainedSnapshots, ...incoming.snapshots],
                    materializations: [...retainedMaterializations, ...incoming.materializations],
                    releases: [...retainedReleases, ...(incoming.releases ?? [])],
                });
            const replacedPluginIds = new Set(incoming.intentReads.map((entry) => entry.pluginId));
            const retainedIntentReads = canMerge
                ? previous.snapshot.intentReads.filter((entry) => !replacedPluginIds.has(entry.pluginId))
                : [];
            const previousIntentReads = new Map(canMerge ? previous.snapshot.intentReads.map(entry => [entry.pluginId, entry]) : []);
            const intentReads = retainAvailabilityRows(canMerge ? previous.snapshot.intentReads : undefined,
                Object.freeze([...retainedIntentReads, ...incoming.intentReads]
                .map(entry => {
                    const held = previousIntentReads.get(entry.pluginId);
                    if (held === entry) return held;
                    const release = held?.response.release === entry.response.release
                        ? entry.response.release
                        : retainIfEqual(held?.response.release, entry.response.release);
                    return release === entry.response.release ? entry : Object.freeze({ ...entry,
                        response: Object.freeze({ ...entry.response, release }) });
                })
                .sort((left, right) => compareCodeUnits(left.pluginId, right.pluginId))),
                (left, right) => left.response.availabilityCursor === right.response.availabilityCursor
                    && sameUnstampedIntentReadRow(left, right));
            const retainedPluginIds = new Set(intentReads.map((entry) => entry.pluginId));
            const stalePluginIds = new Set(canMerge ? previous.stalePluginIds : []);
            for (const pluginId of replacedPluginIds) stalePluginIds.delete(pluginId);
            if (input.intentCensusIncomplete) {
                for (const entry of retainedIntentReads) stalePluginIds.add(entry.pluginId);
            }
            for (const pluginId of input.failedPluginIds ?? []) {
                if (retainedPluginIds.has(pluginId)) stalePluginIds.add(pluginId);
            }
            const changed = publish(Object.freeze({
                scope: Object.freeze({ ...input.scope }),
                ...(namedInventoryOnly ? { namedInventoryOnly: true as const } : {}),
                intentCensusIncomplete: input.intentCensusIncomplete === true && (!canMerge || previous.intentCensusIncomplete === true),
                retiredPluginIds: canMerge ? previous.retiredPluginIds?.filter(pluginId => !replacedPluginIds.has(pluginId)) : [],
                stalePluginIds: Object.freeze([...stalePluginIds].sort(compareCodeUnits)),
                snapshot: Object.freeze({
                    ...incoming,
                    inventoryComplete: input.pluginIds ? canMerge && previous.snapshot.inventoryComplete !== false : incoming.inventoryComplete !== false,
                    availabilityCursor: Math.max(
                        incoming.availabilityCursor,
                        ...incoming.intentReads.map((entry) => entry.response.availabilityCursor),
                        ...(canMerge ? retainedIntentReads.map((entry) => entry.response.availabilityCursor) : []),
                    ),
                    intentReads,
                    snapshots: retainAvailabilityRows(canMerge ? previous.snapshot.snapshots : undefined,
                        Object.freeze(inventory.snapshots),
                        (left, right) => left.serverIdentityId === right.serverIdentityId
                            && left.machineId === right.machineId
                            && left.materializations.length === right.materializations.length
                            && left.materializations.every((row, index) => {
                                const other = right.materializations[index]!;
                                return row === other || (row.observedAt === other.observedAt && sameMaterializationRowUnclocked(row, other));
                            })),
                    materializations: retainAvailabilityRows(canMerge ? previous.snapshot.materializations : undefined,
                        Object.freeze(inventory.materializations),
                        (left, right) => left.observedAt === right.observedAt && sameMaterializationRowUnclocked(left, right)),
                    releases: retainAvailabilityRows(canMerge ? previous.snapshot.releases : undefined,
                        Object.freeze(inventory.releases)),
                }),
            }));
            const failed = input.initialFailure && state?.intentCensusIncomplete
                && areServerAccountScopesEqual(input.initialFailure.scope, input.scope)
                ? initialReadiness.fail(input.initialFailure, derived?.uiInputs) : false;
            if (changed || failed) notify();
            return previous;
        },
        clear: () => {
            const previous = state;
            const failed = initialReadiness.clear();
            declarationBodies = null;
            if (!previous && !failed) return previous;
            state = null;
            derived = null;
            observations = undefined;
            notify();
            return previous;
        },
        retire: (pluginIds) => {
            if (!state || pluginIds.length === 0) return;
            if (pluginIds.every(pluginId => state!.retiredPluginIds?.includes(pluginId))) return;
            const retired = new Set(pluginIds);
            const intentReads = state.snapshot.intentReads.filter((entry) => !retired.has(entry.pluginId));
            publish(Object.freeze({
                scope: state.scope,
                intentCensusIncomplete: state.intentCensusIncomplete,
                ...(state.namedInventoryOnly ? { namedInventoryOnly: true as const } : {}),
                snapshot: Object.freeze({ ...state.snapshot, intentReads: Object.freeze(intentReads) }),
                stalePluginIds: Object.freeze(state.stalePluginIds.filter((pluginId) => !retired.has(pluginId))),
                retiredPluginIds: Object.freeze([...new Set([...(state.retiredPluginIds ?? []), ...pluginIds])]),
            }));
            notify();
        },
        getSnapshot: () => state,
        getObservationSnapshot,
        subscribe,
        bind: (scope) => {
            if (boundReader && areServerAccountScopesEqual(boundReader.scope, scope)) return boundReader.reader;
            const scoped = Object.freeze({ ...scope });
            const readObservationSnapshot = (pluginId?: string) => initialReadiness.read(scoped) ? initialReadiness.getSnapshot()
                : state && areServerAccountScopesEqual(state.scope, scoped) ? getObservationSnapshot(pluginId) : null;
            const reader = createBoundReader({
                scope: scoped,
                readInitialFailure: (pluginId) => pluginId !== undefined && state && areServerAccountScopesEqual(state.scope, scoped)
                    && (state.intentReadsByPluginId.has(pluginId) || state.retiredPluginIds?.includes(pluginId))
                    ? null : initialReadiness.read(scoped),
                readState: () => state,
                subscribe: (listener, pluginId) => {
                    if (pluginId === undefined) return subscribe(listener);
                    const readSnapshot = () => readObservationSnapshot(pluginId);
                    const subscription = { listener, readSnapshot, snapshot: readSnapshot() };
                    pluginListeners.add(subscription);
                    return () => { pluginListeners.delete(subscription); };
                },
                get hostBundledUi() { return hostBundledUi; },
                readDerivedProjection: () => state && areServerAccountScopesEqual(state.scope, scoped) ? derived : null,
                readUiProjectionInputs: () => initialReadiness.readUiProjectionInputs(scoped)
                    ?? (state && areServerAccountScopesEqual(state.scope, scoped) ? derived?.uiInputs ?? null : null),
                readObservationSnapshot,
                loadExactMaterializations: input.loadExactMaterializations?.bind(undefined, scoped),
                loadPluginAvailability: input.loadPluginAvailability?.bind(undefined, scoped),
                ensureBundledDeclarations,
                ensureTargetDeclarations,
                readTargetedDeclaration: loader => targetedDeclarationLoads.get(loader)?.manifest,
                readDeclarationBody: (digest) => readDeclarationBody(scoped, digest),
                ensureDeclarationBodies: (pluginId, digests) => ensureDeclarationBodies(scoped, pluginId, digests),
                loadEventDeclarationIntent: input.loadEventDeclarationIntent?.bind(undefined, scoped),
                notifyDeclarationChange,
            });
            if (!state || areServerAccountScopesEqual(state.scope, scoped)) boundReader = { scope: scoped, reader };
            return reader;
        },
    });
}
