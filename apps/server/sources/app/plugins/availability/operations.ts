import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import { readDeclarationIntentIdentitiesTx, readSelectedDeclarationManifestsTx, type DeclarationIntentIdentity } from './declarationReadRows';
import { readIntentRows, decodeIntentReadRow, readIntentListDeclarations } from './intentReadRows';
import { updateIntentRow } from './intentWriteRows';
import { trimNativeHeap } from '@/utils/runtime/nativeHeapTrim';
import type { Prisma } from "@prisma/client";
import type { z } from "zod/mini";
import { deriveArtifactCoarseKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { acceptsManagedResourceDispositions, readManagedResourceDependenciesInTx } from '@/app/machines/managed/managedRead';
import { type ManagedResourceDependencyV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import { normalizePluginProjectScopeV1, PluginAccountPluginIntentV1Schema, PluginAccountPluginPackageAssetLinkV1Schema, PluginAccountPluginUiArtifactLinkV1Schema, PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE, isExactPluginMachineMaterializationReleaseCorrespondenceV1, isPluginUiReleaseSlotCompatibleWithArtifactLinkV1, PluginAvailabilityPortableReleaseSourceClassV1Schema, PluginMachineMaterializationV1Schema, PluginUiArtifactHostingCapabilityV1Schema, PluginUiReleaseSlotV1Schema, normalizePluginMachineMaterializationSnapshotV1, projectPluginMachineMaterializationReportFactsV1, snapshotPluginReleaseFactsV1, mergePluginReleaseUiSlotsV1, type PluginAccountPluginUiArtifactLinkV1, type PluginAccountPluginPackageAssetLinkV1, type PluginMachineMaterializationV1, type PluginMachineMaterializationSnapshotV1, type PluginReleaseFactsV1, type PluginUiArtifactHostingCapabilityV1, type PluginUiReleaseSlotV1 } from '@happier-dev/protocol/plugins/availability/v1';
import {
    parseDecodedPluginAvailabilityCollectionWritersClaimV1,
    parsePluginAvailabilityCollectionWritersClaimBatchV1,
    type PluginAvailabilityCollectionWritersClaimActionInputV1,
    type PluginAvailabilityCollectionWritersClaimBatchOutputV1,
} from '@happier-dev/protocol/plugins/availability/actions';
import { PluginAvailabilityIntentReadActionInputV1Schema, PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentSetActionInputV1Schema, PluginAvailabilityCollectionWritersClaimActionInputV1Schema, PluginAvailabilityMaterializationsReadActionInputV1Schema, PluginAvailabilityMaterializationsReportActionInputV1Schema, PluginAvailabilityReleaseReadActionInputV1Schema, PluginAvailabilityReleasePublishActionInputV1Schema, PluginAvailabilityPackageAssetPublishActionInputV1Schema, PluginAvailabilityPackageAssetReadActionInputV1Schema, PluginAvailabilityPackageAssetRemoveActionInputV1Schema, PluginAvailabilityUiArtifactPublishActionInputV1Schema, PluginAvailabilityUiArtifactBrowserFrameIssueActionInputV1Schema, PluginAvailabilityUiArtifactBrowserFrameIssueActionOutputV1Schema, PluginAvailabilityUiArtifactReadActionInputV1Schema, PluginAvailabilityUiArtifactRemoveActionInputV1Schema, type PluginAvailabilityArtifactReadEnvelopeV1, type PluginAvailabilityIntentReadActionOutputV1, type PluginAvailabilityIntentsListActionOutputV1, type PluginAvailabilityIntentSetActionOutputV1, type PluginAvailabilityCollectionWritersClaimActionOutputV1, type PluginAvailabilityMaterializationsReadActionOutputV1, type PluginAvailabilityMaterializationsReportActionOutputV1, type PluginAvailabilityReleaseReadActionOutputV1, type PluginAvailabilityReleasePublishActionOutputV1, type PluginAvailabilityPackageAssetPublishActionOutputV1, type PluginAvailabilityPackageAssetReadActionOutputV1, type PluginAvailabilityPackageAssetRemoveActionOutputV1, type PluginAvailabilityUiArtifactPublishActionOutputV1, type PluginAvailabilityUiArtifactBrowserFrameIssueActionOutputV1, type PluginAvailabilityUiArtifactBrowserFrameIssueActionInputV1, type PluginAvailabilityUiArtifactReadActionOutputV1, type PluginAvailabilityUiArtifactRemoveActionOutputV1 } from '@happier-dev/protocol/plugins/availability/actions';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { PluginAvailabilityUiArtifactReadActionInputV1 } from '@happier-dev/protocol/plugins/availability/actions';
import { isPluginCollectionSchemaWideningV1, type PluginCollectionQuotaDimensionV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { supportsMachineOperationProtocolCapabilityV1, type MachineOperationProtocolCapabilityNameV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { type PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import { type ArtifactAccountEncryptionMigrationOwnershipV1 } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import { decodePackageAssetArchiveBodyV1, openPackageAssetArchiveV1, PLUGIN_PACKAGE_ASSET_ARCHIVE_KIND_V1 } from '@happier-dev/protocol/plugins/availability/packageAssetV1';
import * as privacyKit from "privacy-kit";
import type { VerifiedPluginInstallationPublisher } from "@/app/plugins/installations/publisherProof";

import { acquireAccountChangePublicationLocksInTx, beforeAccountChangePublication, markAccountChanged, markSqlitePluginAvailabilityChanges } from "@/app/changes/markAccountChanged";
import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";
import { resolvePluginUiArtifactHostingCapability } from "@/app/features/pluginsFeature";
import {
    createArtifactTx,
} from "@/app/artifacts/artifactWriteService";
import {
    artifactDataKeyMatchesAccountMode,
    artifactStoredContentMatchesAccountMode,
    isPlainArtifactDataKeyBytes,
    openArtifactStoredContentPair,
} from "@/app/artifacts/artifactStoredContent";
import { decodePluginUiArtifactArchiveBodyV1, openPluginUiArtifactArchiveV1, PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1, type PluginUiArtifactArchiveOpenedV1 } from '@happier-dev/protocol/plugins/ui';
import { deriveGeneratedHostedWebAssetPolicyV1, resolveHostedWebAssetPolicy, type GeneratedHostedWebAssetPolicyV1 } from '@happier-dev/protocol/plugins/ui/hostedWebAssetPolicy';
import { PluginUiArtifactDigestV1Schema, type PluginUiArtifactDigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import {
    PluginCollectionContractMaterializationError,
    PluginCollectionWriterReadinessError,
    createSqliteCollectionWriterContractPreparer,
    materializePluginCollectionContractsTx,
    type MaterializedPluginCollectionContract,
    preparePluginCollectionWritableContractsTx,
    readMaterializedPluginCollectionDeclaration,
    readMaterializedPluginCollectionContract,
} from "@/app/plugins/data/collections/contracts";
import { promotePluginCollectionCandidatePreparationInTx } from "@/app/plugins/data/collections/candidatePreparation";
import { readCollectionSharingAudienceInTx, readCollectionSharingAudiencesInTx } from "@/app/plugins/data/collections/sharingStorage";
import { readStagedCollectionPreparationPluginIdsTx, retirePluginCollectionCandidatePreparationStagesTx } from "@/app/plugins/data/collections/candidatePreparationLifecycle";
import { getOrCreateServerIdentityId, readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { requireManagedControllerInTx } from "@/app/machines/managed/managedRows";
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { persistentMachineWhere } from "@/app/machines/machineSelection";
import { db, isPrismaErrorCode } from "@/storage/db";
import { inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/prisma";
import { hasWebLatencyDriverStatements, recordWebLatencyPhase, timeWebLatencyPhase, withWebLatencyDriverStatements } from "@/utils/webLatencyTrace";
import { storageSql } from "@/storage/storageSql";
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { warn } from "@/utils/logging/log";

import {
    createBrowserArtifactCapabilityUrl,
    isBrowserArtifactCapabilityRequestOnArtifactOrigin,
    mintBrowserArtifactCapability,
    resolveBrowserArtifactCapabilityConfig,
    verifyBrowserArtifactCapability,
} from "./browserArtifactCapability";
import { applyPluginDeclarationWritesTx, type PluginDeclarationWrite } from "./declarationWriteRows";
import {
    createReleaseLessDeclarationV1,
    isSplitReleaseLessDeclaration,
    planPluginDeclarationChange,
    type PluginDeclarationChange,
    type ReleaseLessDeclarationV1,
    readCurrentReleaseLessDeclarationV1,
    findReleaseLessDeclarationByDigest,
    readCurrentPluginDeclarationV1,
    readCurrentMachinePluginDeclarationsV1,
    readReleaseLessDeclarationBodiesTx,
    readReleaseLessDeclarationListSummary,
    mergeReleaseLessDeclarationV2,
    readStoredPluginManifestV2,
} from "./currentDeclaration";

type Awaitable<T> = T | Promise<T>;

export type PluginAvailabilityOperationErrorCode =
    | "managed_resources_review_required"
    | "plugin_availability_authentication_required"
    | "plugin_availability_invalid_request"
    | "plugin_availability_publisher_proof_required"
    | "plugin_account_not_found"
    | "plugin_release_content_conflict"
    | "plugin_release_collection_contract_mismatch"
    | "plugin_release_not_found"
    | "plugin_declaration_not_found"
    | "plugin_intent_revision_conflict"
    | "plugin_intent_writable_collections_not_ready"
    | "plugin_intent_release_selected"
    | "plugin_collection_contract_conflict"
    | "collection_quota_incompatible"
    | "plugin_materialization_machine_mismatch"
    | "plugin_materialization_server_identity_mismatch"
    | "plugin_ui_artifact_hosting_unsupported"
    | "plugin_ui_artifact_hosting_not_opted_in"
    | "plugin_ui_artifact_hosting_limit_exceeded"
    | "plugin_ui_artifact_invalid_content"
    | "plugin_ui_artifact_conflict"
    | "plugin_ui_artifact_not_found"
    | "plugin_ui_artifact_browser_e2ee_unavailable"
    | "plugin_package_asset_hosting_unsupported"
    | "plugin_package_asset_hosting_not_opted_in"
    | "plugin_package_asset_hosting_limit_exceeded"
    | "plugin_package_asset_invalid_content"
    | "plugin_package_asset_conflict"
    | "plugin_package_asset_not_found";

export class PluginAvailabilityOperationError extends Error {
    readonly resources: readonly ManagedResourceDependencyV1[] | undefined;
    readonly code: PluginAvailabilityOperationErrorCode;
    readonly dimension: PluginCollectionQuotaDimensionV1 | undefined;
    readonly effectiveMaximum: number | undefined;
    readonly collectionId: string | undefined;

    constructor(
        code: PluginAvailabilityOperationErrorCode,
        details?: Readonly<{ collectionId: string }> | Readonly<{
            dimension: PluginCollectionQuotaDimensionV1;
            effectiveMaximum: number;
        }>,
        resources?: readonly ManagedResourceDependencyV1[],
    ) {
        super(code);
        this.name = "PluginAvailabilityOperationError";
        this.code = code;
        const quota = details && "dimension" in details ? details : undefined;
        this.collectionId = details && "collectionId" in details ? details.collectionId : undefined;
        this.dimension = quota?.dimension;
        this.effectiveMaximum = quota?.effectiveMaximum;
        this.resources = resources;
    }
}

/** HTTP and direct callers share the operation's single untrusted-input admission. */
function parseOperationInput<TSchema extends z.ZodMiniType>(schema: TSchema, input: unknown): z.infer<TSchema> {
    const parsed = schema.safeParse(input);
    if (parsed.success) return parsed.data;
    throw new PluginAvailabilityOperationError("plugin_availability_invalid_request");
}

export type PluginAvailabilityBrowserArtifactFrameResponse = Readonly<{
    bytes: Uint8Array;
    contentType: string;
    headers: Readonly<Record<string, string>>;
}>;

type CurrentPlainBrowserArtifactFrame = Readonly<{
    link: PluginAccountPluginUiArtifactLinkV1;
    archive: PluginUiArtifactArchiveOpenedV1;
    hostedWebPolicy: GeneratedHostedWebAssetPolicyV1;
}>;

const BROWSER_ARTIFACT_FRAME_CACHE_MAX_ENTRIES = 32;
const BROWSER_ARTIFACT_FRAME_CACHE_MAX_BYTES = 32 * 1024 * 1024;

type CachedPlainBrowserArtifactFrame = Readonly<{
    pluginId: string;
    archive: PluginUiArtifactArchiveOpenedV1;
    hostedWebPolicy: GeneratedHostedWebAssetPolicyV1;
    byteLength: number;
}>;

type BrowserArtifactFrameMetadataRawRow = Readonly<{
    account_encryption_mode: string;
    release_id: string | null;
    release_account_id: string | null;
    release_plugin_id: string | null;
    release_version: string | null;
    release_archive_digest_sha256: string | null;
    release_normalized_manifest: unknown;
    release_collection_contracts: unknown;
    release_ui_slots: unknown;
    release_package_asset_archive: unknown;
    intent_desired_version: string | null;
    intent_enabled: boolean | number | bigint | null;
    intent_offline_ui_hosting: string | null;
    link_contribution_id: string | null;
    link_tier: string | null;
    link_platform: string | null;
    link_artifact_id: string | null;
    link_artifact_digest: string | null;
    link_compatibility: unknown;
    artifact_account_id: string | null;
}>;

function parseRawJsonIfString(value: unknown): unknown {
    if (typeof value !== "string") return value;
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

function createBrowserArtifactFrameLru(maxEntries: number, maxBytes: number) {
    const entries = new Map<string, CachedPlainBrowserArtifactFrame>();
    let totalBytes = 0;
    return {
        get(key: string): CachedPlainBrowserArtifactFrame | null {
            const entry = entries.get(key);
            if (!entry) return null;
            entries.delete(key);
            entries.set(key, entry);
            return entry;
        },
        set(key: string, entry: CachedPlainBrowserArtifactFrame): void {
            if (entry.byteLength > maxBytes) return;
            const existing = entries.get(key);
            if (existing) {
                totalBytes -= existing.byteLength;
                entries.delete(key);
            }
            while (
                entries.size >= maxEntries
                || (totalBytes + entry.byteLength > maxBytes && entries.size > 0)
            ) {
                const oldestKey = entries.keys().next().value;
                if (oldestKey === undefined) break;
                const oldest = entries.get(oldestKey)!;
                entries.delete(oldestKey);
                totalBytes -= oldest.byteLength;
            }
            entries.set(key, entry);
            totalBytes += entry.byteLength;
        },
    };
}

type StoredReleaseFactsRow = Readonly<{
    pluginId: string;
    version: string;
    archiveDigestSha256: string;
    normalizedManifest: unknown;
    collectionContracts: unknown;
    uiSlots: unknown;
    packageAssetArchive: unknown | null;
}>;

type StoredReleaseRow = StoredReleaseFactsRow & Readonly<{ id: string; accountId: string }>;

type StoredUiArtifactLinkRow = Readonly<{
    contributionId: string;
    tier: string;
    platform: string;
    artifactId: string;
    artifactDigest: string;
    compatibility: unknown;
    release: Readonly<{
        accountId: string;
        pluginId: string;
        version: string;
    }>;
}>;

type StoredPackageAssetArtifactRow = Readonly<{
    id: string;
    accountId: string;
    header: Uint8Array;
    headerVersion: number;
    body: Uint8Array;
    bodyVersion: number;
    dataEncryptionKey: Uint8Array;
    seq: number;
}>;

type StoredUiArtifactLinkWithArtifactRow = StoredUiArtifactLinkRow & Readonly<{
    artifact: StoredPackageAssetArtifactRow;
}>;

type StoredPackageAssetLinkRow = Readonly<{
    accountId: string;
    pluginId: string;
    version: string;
    packageAssetArchive: unknown | null;
    packageAssetArtifactId: string | null;
    packageAssetArtifact: StoredPackageAssetArtifactRow | null;
}>;

type StoredIntentRow = Readonly<{
    pluginId: string;
    desiredVersion: string | null;
    enabled: boolean;
    projectScope: unknown;
    offlineUiHosting: string;
    writableCollections: unknown;
    releaseLessDeclaration: unknown;
    revision: bigint;
}>;

const AVAILABILITY_CHANGE_ACTION = "availability" as const;

function availabilityChangeHint(pluginId: string) {
    return {
        pluginDomain: AVAILABILITY_CHANGE_ACTION,
        pluginId,
    };
}

function comparePluginIds(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

async function markAvailabilityChangedTx(
    tx: Tx,
    accountId: string,
    pluginId: string,
): ReturnType<typeof markAccountChanged> {
    const hint = availabilityChangeHint(pluginId);
    return await markAccountChanged(tx, {
        accountId,
        kind: "pluginDomain",
        entityId: buildPluginDomainAccountChangeEntityId(hint),
        hint,
    });
}

/** Removal validates the same Account-mode decision again under terminal publication locking. */
async function admitHostedArtifactRemovalAccountModeTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    dataEncryptionKey: Uint8Array;
    kind: HostedArtifactKind;
}>): Promise<void> {
    const matchesCurrentAccountMode = async (tx: Tx) => {
        const account = await tx.account.findUnique({
            where: { id: params.accountId },
            select: { encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true },
        });
        const currentness = account ? deriveAccountEncryptionCurrentnessFromRow(account) : null;
        return currentness?.status === "ready" && artifactDataKeyMatchesAccountMode({
            mode: currentness.currentness.encryptionMode,
            dataEncryptionKey: params.dataEncryptionKey,
        });
    };
    if (!await matchesCurrentAccountMode(params.tx)) {
        throw new PluginAvailabilityOperationError(params.kind === "ui"
            ? "plugin_ui_artifact_invalid_content" : "plugin_package_asset_invalid_content");
    }
    beforeAccountChangePublication(params.tx, [params.accountId], async tx => {
        if (!await matchesCurrentAccountMode(tx)) {
            throw new TransactionReplayRequiredError("hosted-artifact-removal-mode-changed");
        }
    });
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
        throw new TypeError("Availability JSON values must be serializable");
    }
    return JSON.parse(serialized) as Prisma.InputJsonValue;
}

function releaseFactsFromRow(row: StoredReleaseFactsRow): PluginReleaseFactsV1 {
    const manifest = readStoredPluginManifestV2(row.normalizedManifest, row.pluginId);
    const digest = PluginUiArtifactDigestV1Schema.safeParse(row.archiveDigestSha256);
    if (!manifest || manifest.version !== row.version || !digest.success
        || !Array.isArray(row.collectionContracts) || !Array.isArray(row.uiSlots)
        || row.packageAssetArchive === null || typeof row.packageAssetArchive !== "object" || Array.isArray(row.packageAssetArchive)) {
        throw new PluginAvailabilityOperationError(
            "plugin_release_content_conflict",
        );
    }
    // publishRelease is the sole writer of these immutable normalized bodies.
    // Exact archive/slot agreement is checked by the correspondence owner below.
    return {
        ref: {
            pluginId: row.pluginId,
            version: row.version,
        },
        archiveDigestSha256: digest.data,
        normalizedManifest: manifest,
        collectionContracts: row.collectionContracts as PluginReleaseFactsV1["collectionContracts"],
        uiSlots: row.uiSlots as PluginReleaseFactsV1["uiSlots"],
        packageAssetArchive: row.packageAssetArchive as PluginReleaseFactsV1["packageAssetArchive"],
    };
}

function intentFromRow(row: Omit<StoredIntentRow, "releaseLessDeclaration">) {
    return PluginAccountPluginIntentV1Schema.parse({
        pluginId: row.pluginId,
        desiredVersion: row.desiredVersion,
        enabled: row.enabled,
        ...(row.projectScope == null ? {} : { projectScope: row.projectScope }),
        offlineUiHosting: row.offlineUiHosting,
        writableCollections: row.writableCollections,
        revision: row.revision.toString(),
    });
}

/**
 * The release normalizer orders collection refs by this same qualified key.
 * Availability compares requested writers with the selected release or the
 * existing claim. Data owns contract validation and readiness.
 */
function collectionContractsEqual(
    left: readonly Readonly<{
        pluginId: string;
        collectionId: string;
        schemaVersion: number;
        contractDigest: string;
    }>[],
    right: readonly Readonly<{
        pluginId: string;
        collectionId: string;
        schemaVersion: number;
        contractDigest: string;
    }>[],
): boolean {
    const normalize = (contracts: typeof left) => (
        [...contracts].sort((first, second) => (
            `${first.pluginId}\u0000${first.collectionId}`.localeCompare(
                `${second.pluginId}\u0000${second.collectionId}`,
            )
        ))
    );
    return createCanonicalJsonSigningInput(normalize(left))
        === createCanonicalJsonSigningInput(normalize(right));
}

async function retainSelectedPluginReleaseArchivesTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    selectedVersion: string | null;
    priorSelectedVersion: string | null;
}>): Promise<void> {
    const releases = await input.tx.accountPluginRelease.findMany({
        where: { accountId: input.accountId, pluginId: input.pluginId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
            id: true,
            version: true,
            packageAssetArtifactId: true,
            uiArtifacts: { select: { artifactId: true } },
        },
    });
    const archiveVersions = new Set(
        [input.selectedVersion, input.priorSelectedVersion].filter(
            (version): version is string => version !== null,
        ),
    );
    const releasesToPrune = releases.filter(
        (release) => !archiveVersions.has(release.version),
    );
    const artifactIdsToPrune = releasesToPrune.flatMap((release) => [
        release.packageAssetArtifactId,
        ...release.uiArtifacts.map((link) => link.artifactId),
    ]).filter((artifactId): artifactId is string => artifactId !== null);
    if (artifactIdsToPrune.length === 0) return;
    const account = await input.tx.account.findUnique({
        where: { id: input.accountId },
        select: {
            encryptionMode: true,
            publicKey: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
        },
    });
    const artifacts = await input.tx.artifact.findMany({
        where: {
            accountId: input.accountId,
            id: { in: artifactIdsToPrune },
        },
        select: { id: true, dataEncryptionKey: true },
    });
    const currentness = account
        ? deriveAccountEncryptionCurrentnessFromRow(account)
        : null;
    const artifactById = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
    const mismatchedPackageAsset = releasesToPrune.some((release) => {
        const artifact = release.packageAssetArtifactId
            ? artifactById.get(release.packageAssetArtifactId)
            : null;
        return artifact !== null && artifact !== undefined && (
            currentness?.status !== "ready"
            || !artifactDataKeyMatchesAccountMode({
                mode: currentness.currentness.encryptionMode,
                dataEncryptionKey: artifact.dataEncryptionKey,
            })
        );
    });
    if (mismatchedPackageAsset) {
        throw new PluginAvailabilityOperationError(
            "plugin_package_asset_invalid_content",
        );
    }
    if (
        currentness?.status !== "ready"
        || releasesToPrune.some((release) => release.uiArtifacts.some((link) => {
            const artifact = artifactById.get(link.artifactId);
            return artifact !== undefined && !artifactDataKeyMatchesAccountMode({
                mode: currentness.currentness.encryptionMode,
                dataEncryptionKey: artifact.dataEncryptionKey,
            });
        }))
    ) {
        throw new PluginAvailabilityOperationError(
            "plugin_ui_artifact_invalid_content",
        );
    }
    for (const release of releases) {
        if (!archiveVersions.has(release.version)) {
            const artifactIds = [
                release.packageAssetArtifactId,
                ...release.uiArtifacts.map((link) => link.artifactId),
            ].filter((artifactId): artifactId is string => artifactId !== null);
            await input.tx.accountPluginUiArtifact.deleteMany({ where: { releaseId: release.id } });
            if (release.packageAssetArtifactId !== null) {
                await input.tx.accountPluginRelease.update({
                    where: { id: release.id },
                    data: { packageAssetArtifactId: null },
                });
            }
            if (artifactIds.length > 0) {
                await input.tx.artifact.deleteMany({
                    where: { accountId: input.accountId, id: { in: artifactIds } },
                });
            }
        }
    }
}

function parseExpectedIntentRevision(value: string | null): bigint | null {
    if (value === null) return null;
    try {
        const revision = BigInt(value);
        if (revision < BigInt(0) || revision.toString() !== value) {
            throw new Error("Intent revision must be a canonical non-negative integer.");
        }
        return revision;
    } catch {
        throw new PluginAvailabilityOperationError(
            "plugin_availability_invalid_request",
        );
    }
}

async function materializeReleaseCollectionContractsTx(
    tx: Tx,
    facts: PluginReleaseFactsV1,
): Promise<void> {
    try {
        const materialized = await materializePluginCollectionContractsTx({
            tx,
            pluginId: facts.ref.pluginId,
            contributions: facts.normalizedManifest.contributes.accountCollections,
        });
        if (
            createCanonicalJsonSigningInput(materialized.map(({ ref }) => ref))
            !== createCanonicalJsonSigningInput(facts.collectionContracts)
        ) {
            throw new PluginAvailabilityOperationError(
                "plugin_release_collection_contract_mismatch",
            );
        }
    } catch (error) {
        if (error instanceof PluginAvailabilityOperationError) throw error;
        if (error instanceof PluginCollectionContractMaterializationError) {
            throw new PluginAvailabilityOperationError(
                "plugin_release_collection_contract_mismatch",
            );
        }
        throw error;
    }
}

const INTENT_METADATA_SELECT = {
    pluginId: true,
    desiredVersion: true,
    enabled: true,
    projectScope: true,
    offlineUiHosting: true,
    writableCollections: true,
    revision: true,
} as const;

const INTENT_ROW_SELECT = { ...INTENT_METADATA_SELECT, releaseLessDeclaration: true } as const;

type SqliteClaimBatch = Readonly<{
    declarationWrites: PluginDeclarationWrite[];
    changedPluginIds: string[];
    fencedAccountIds: Set<string>;
    prepareContracts: ReturnType<typeof createSqliteCollectionWriterContractPreparer>;
    readAudience(pluginId: string): Promise<readonly string[]>;
    readCleanupCandidates(): Promise<{
        staged: ReadonlySet<string>;
        archives: ReadonlySet<string>;
    }>;
}>;

function createSqliteClaimBatch(tx: Tx, accountId: string, pluginIds: readonly string[]): SqliteClaimBatch {
    // All admitted claim IDs are distinct. A claim can promote or retire its
    // own stages and archives, but cannot create them for another claim.
    const readCleanupCandidates = async () => {
        const staged = new Set<string>();
        const archives = new Set<string>();
        for (const values of portableQueryChunks({ values: pluginIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const stageRows = await readStagedCollectionPreparationPluginIdsTx({ tx, accountId, pluginIds: values });
            for (const row of stageRows) staged.add(row.pluginId);
            const releaseRows = await tx.accountPluginRelease.findMany({
                where: {
                    accountId, pluginId: { in: [...values] },
                    OR: [{ packageAssetArtifactId: { not: null } }, { uiArtifacts: { some: {} } }],
                },
                select: { pluginId: true },
                distinct: ["pluginId"],
            });
            for (const row of releaseRows) archives.add(row.pluginId);
        }
        return { staged, archives };
    };
    let cleanup: ReturnType<typeof readCleanupCandidates> | undefined;
    const readAudiences = async () => {
        const audiences = new Map<string, string[]>();
        for (const values of portableQueryChunks({ values: pluginIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await readCollectionSharingAudiencesInTx(tx, { accountId, pluginId: { in: [...values] } });
            for (const [pluginId, audience] of rows) audiences.set(pluginId, audience);
        }
        return audiences;
    };
    let audiences: ReturnType<typeof readAudiences> | undefined;
    return {
        declarationWrites: [],
        changedPluginIds: [],
        fencedAccountIds: new Set(),
        prepareContracts: createSqliteCollectionWriterContractPreparer(tx, accountId),
        async readAudience(pluginId) {
            return (await (audiences ??= readAudiences())).get(pluginId) ?? [];
        },
        readCleanupCandidates: () => cleanup ??= readCleanupCandidates(),
    };
}

/**
 * The one intent transition body shared by the present-user release
 * selection and the release-less writer claim. Availability remains the
 * release/currentness and final CAS owner; Data only consumes the current
 * source plus the selected target inside this transaction and returns a
 * readiness result before the intent is published.
 */
async function transitionIntentTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    current: StoredIntentRow | null;
    sqliteBatch?: SqliteClaimBatch;
    materialized?: readonly MaterializedPluginCollectionContract[];
    next: Readonly<{
        desiredVersion: string | null;
        enabled: boolean;
        projectScope?: PluginAvailabilityIntentSetActionOutputV1['intent']['projectScope'] | null;
        offlineUiHosting: "disabled" | "enabled";
        writableCollections: readonly PluginCollectionContractRefV1[];
        releaseLessDeclaration: ReleaseLessDeclarationV1 | null;
        declarationChange?: PluginDeclarationChange;
    }>;
}>): Promise<PluginAvailabilityIntentSetActionOutputV1> {
    const { tx, accountId, pluginId, current, next, sqliteBatch, materialized } = input;
    if (next.desiredVersion !== null && next.releaseLessDeclaration !== null) {
        throw new TypeError("A selected release cannot carry a release-less declaration");
    }
    const cleanup = await sqliteBatch?.readCleanupCandidates();
    const promotion = await promotePluginCollectionCandidatePreparationInTx({
        tx,
        accountId,
        pluginId,
        currentIntent: current,
        targetReleaseVersion: next.desiredVersion,
        targetReleaseLessDeclaration: next.releaseLessDeclaration,
        targetContracts: next.writableCollections,
        materialized,
    });
    const resolvedContracts = promotion?.contracts ?? materialized;
    const prepared = sqliteBatch
        ? await sqliteBatch.prepareContracts(pluginId, next.writableCollections, resolvedContracts, promotion?.promoted === true)
        : await preparePluginCollectionWritableContractsTx({
            tx, accountId, pluginId, contracts: next.writableCollections, materialized: resolvedContracts,
        });
    // Any successful intent transition retires residual candidate outputs.
    // Promotion removed its exact source stages above; this broad lifecycle
    // cleanup covers cancelled/replaced and no-row bindings without making
    // stages an activation owner.
    if (!cleanup || cleanup.staged.has(pluginId)) {
        await retirePluginCollectionCandidatePreparationStagesTx({ tx, accountId, pluginId });
    }
    const keepsDeclaration = current?.desiredVersion === null && next.desiredVersion === null;
    const releaseLessDeclarationText = next.declarationChange?.referenceText ?? (keepsDeclaration ? undefined : null);
    const clearsSplitDeclaration = releaseLessDeclarationText === null && isSplitReleaseLessDeclaration(current?.releaseLessDeclaration);
    const persistDeclaration = async () => {
        if (!next.declarationChange && !clearsSplitDeclaration) return;
        const write = { pluginId, change: next.declarationChange, clear: clearsSplitDeclaration };
        if (sqliteBatch) sqliteBatch.declarationWrites.push(write);
        else await applyPluginDeclarationWritesTx(tx, accountId, [write]);
    };
    const data = {
        desiredVersion: next.desiredVersion,
        enabled: next.enabled,
        offlineUiHosting: next.offlineUiHosting,
        writableCollections: toPrismaJson(prepared.contracts),
    };
    const projectScope = next.projectScope === undefined
        ? (current ? intentFromRow(current).projectScope : undefined)
        : (next.projectScope ?? undefined);
    if (!current) {
        const created = await tx.accountPluginIntent.create({
            data: { accountId, pluginId, ...data, revision: BigInt(0),
                projectScope: projectScope === undefined ? getActivePrismaRuntime().DbNull : toPrismaJson(projectScope),
                releaseLessDeclaration: releaseLessDeclarationText == null ? getActivePrismaRuntime().DbNull
                    : JSON.parse(releaseLessDeclarationText) as Prisma.InputJsonValue },
            select: INTENT_METADATA_SELECT,
        });
        await persistDeclaration();
        if (!cleanup || cleanup.archives.has(pluginId)) {
            await retainSelectedPluginReleaseArchivesTx({
                tx, accountId, pluginId, selectedVersion: next.desiredVersion, priorSelectedVersion: null,
            });
        }
        if (sqliteBatch) sqliteBatch.changedPluginIds.push(pluginId);
        else await markAvailabilityChangedTx(tx, accountId, pluginId);
        return { intent: intentFromRow(created) };
    }
    const updated = await updateIntentRow(tx, {
        accountId, pluginId, revision: current.revision, ...next,
        projectScope,
        writableCollections: prepared.contracts,
        releaseLessDeclarationText,
    });
    if (updated !== 1) {
        throw new PluginAvailabilityOperationError("plugin_intent_revision_conflict");
    }
    await persistDeclaration();
    if (next.desiredVersion !== current.desiredVersion && (!cleanup || cleanup.archives.has(pluginId))) {
        await retainSelectedPluginReleaseArchivesTx({
            tx,
            accountId,
            pluginId,
            selectedVersion: next.desiredVersion,
            priorSelectedVersion: current.desiredVersion,
        });
    }
    if (sqliteBatch) sqliteBatch.changedPluginIds.push(pluginId);
    else await markAvailabilityChangedTx(tx, accountId, pluginId);
    return { intent: intentFromRow({ ...current, ...data, projectScope, revision: current.revision + BigInt(1) }) };
}

/** Maps Data readiness and CAS races to the typed Availability contract. */
function intentTransitionError(error: unknown): unknown {
    if (error instanceof PluginCollectionWriterReadinessError) {
        if (
            error.code === "collection_quota_incompatible"
            && error.dimension !== undefined
            && error.effectiveMaximum !== undefined
        ) {
            return new PluginAvailabilityOperationError(
                "collection_quota_incompatible",
                {
                    dimension: error.dimension,
                    effectiveMaximum: error.effectiveMaximum,
                },
            );
        }
        return new PluginAvailabilityOperationError(
            "plugin_intent_writable_collections_not_ready",
        );
    }
    if (isPrismaErrorCode(error, "P2002")) {
        return new PluginAvailabilityOperationError("plugin_intent_revision_conflict");
    }
    return error;
}

function linkFromRow(
    row: StoredUiArtifactLinkRow,
    slot: PluginUiReleaseSlotV1,
): PluginAccountPluginUiArtifactLinkV1 {
    return PluginAccountPluginUiArtifactLinkV1Schema.parse({
        release: {
            pluginId: row.release.pluginId,
            version: row.release.version,
        },
        contributionId: row.contributionId,
        artifactId: slot.artifactId,
        tier: row.tier,
        platform: row.platform,
        accountArtifactId: row.artifactId,
        artifactDigest: row.artifactDigest,
        hostUiApiRange: slot.hostUiApiRange,
    });
}

function packageAssetFactsFromRow(row: StoredReleaseRow): PluginReleaseFactsV1 {
    if (row.packageAssetArchive === null) {
        // A pre-feature release has no immutable archive authority. It must
        // remain unavailable rather than receiving a fabricated descriptor.
        throw new PluginAvailabilityOperationError(
            "plugin_package_asset_not_found",
        );
    }
    try {
        return releaseFactsFromRow(row);
    } catch {
        throw new PluginAvailabilityOperationError(
            "plugin_package_asset_conflict",
        );
    }
}

function packageAssetLinkFromRow(
    row: Omit<StoredPackageAssetLinkRow, "packageAssetArtifact"> & Readonly<{
        packageAssetArtifact: Pick<StoredPackageAssetArtifactRow, "id" | "accountId"> | null;
    }>,
    descriptor: PluginReleaseFactsV1["packageAssetArchive"],
): PluginAccountPluginPackageAssetLinkV1 | null {
    if (
        row.packageAssetArtifactId === null
        || row.packageAssetArtifact === null
        || row.packageAssetArtifact.id !== row.packageAssetArtifactId
        || row.packageAssetArtifact.accountId !== row.accountId
    ) {
        return null;
    }
    const parsed = PluginAccountPluginPackageAssetLinkV1Schema.safeParse({
        release: { pluginId: row.pluginId, version: row.version },
        artifactId: row.packageAssetArtifactId,
        descriptor,
    });
    return parsed.success ? parsed.data : null;
}

function slotsEqual(
    left: PluginUiReleaseSlotV1,
    right: PluginUiReleaseSlotV1,
): boolean {
    return createCanonicalJsonSigningInput(
        PluginUiReleaseSlotV1Schema.parse(left),
    ) === createCanonicalJsonSigningInput(
        PluginUiReleaseSlotV1Schema.parse(right),
    );
}

type UiArtifactSlotCoordinates = Pick<PluginUiReleaseSlotV1, "contributionId" | "tier" | "platform">;

function slotCoordinates(slot: UiArtifactSlotCoordinates) {
    return {
        contributionId: slot.contributionId,
        tier: slot.tier,
        platform: slot.platform,
    };
}

function decodeArtifactEnvelope(input: Readonly<{
    header: string;
    body: string;
    dataEncryptionKey: string;
}>, invalidContentCode: PluginAvailabilityOperationErrorCode = "plugin_ui_artifact_invalid_content") {
    try {
        return {
            header: privacyKit.decodeBase64(input.header),
            body: privacyKit.decodeBase64(input.body),
            dataEncryptionKey: privacyKit.decodeBase64(input.dataEncryptionKey),
        };
    } catch {
        throw new PluginAvailabilityOperationError(
            invalidContentCode,
        );
    }
}

function readArtifactArchiveBodyString(value: unknown): string | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const body = (value as Readonly<Record<string, unknown>>).body;
    return typeof body === "string" ? body : null;
}

function artifactBytesEqual(left: Uint8Array, right: Uint8Array): boolean {
    return left.byteLength === right.byteLength
        && left.every((value, index) => value === right[index]);
}

function copyArtifactBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy;
}

function storedArtifactMatchesEnvelope(input: Readonly<{
    accountId: string;
    mode: "plain" | "e2ee";
    artifact: StoredPackageAssetArtifactRow;
    envelope: Readonly<{
        header: Uint8Array;
        body: Uint8Array;
        dataEncryptionKey: Uint8Array;
    }>;
}>): boolean {
    const opened = openArtifactStoredContentPair({
        accountId: input.accountId,
        artifactId: input.artifact.id,
        mode: input.mode,
        dataEncryptionKey: input.artifact.dataEncryptionKey,
        header: input.artifact.header,
        body: input.artifact.body,
    });
    return opened !== null
        && artifactBytesEqual(opened.header, input.envelope.header)
        && artifactBytesEqual(opened.body, input.envelope.body)
        && artifactBytesEqual(
            input.artifact.dataEncryptionKey,
            input.envelope.dataEncryptionKey,
        );
}

async function isStoredHostedArtifactRejoin(input: Readonly<{
    tx: Tx;
    accountId: string;
    artifactId: string;
    link: Readonly<{ artifactId: string; artifact: StoredPackageAssetArtifactRow }>;
    envelope: Readonly<{ header: Uint8Array; body: Uint8Array; dataEncryptionKey: Uint8Array }>;
}>): Promise<boolean> {
    if (input.link.artifact.accountId !== input.accountId) return false;
    const account = await input.tx.account.findUnique({
        where: { id: input.accountId },
        select: {
            encryptionMode: true,
            publicKey: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
        },
    });
    const currentness = account ? deriveAccountEncryptionCurrentnessFromRow(account) : null;
    if (currentness?.status !== "ready") return false;
    const mode = currentness.currentness.encryptionMode;
    const opened = openArtifactStoredContentPair({
        ...input.link.artifact,
        accountId: input.accountId,
        artifactId: input.link.artifact.id,
        mode,
    });
    if (
        !opened
        || !artifactStoredContentMatchesAccountMode({
            mode: currentness.currentness.encryptionMode,
            ...input.envelope,
        })
        || !artifactStoredContentMatchesAccountMode({
            mode: currentness.currentness.encryptionMode,
            ...opened,
            dataEncryptionKey: input.link.artifact.dataEncryptionKey,
        })
    ) return false;
    if (input.link.artifactId === input.artifactId) {
        return storedArtifactMatchesEnvelope({
            accountId: input.accountId,
            mode,
            artifact: input.link.artifact,
            envelope: input.envelope,
        });
    }
    // The qualified immutable slot is authoritative, not a fresh envelope's
    // nonce or proposed ID. Never absorb an ID already owned by another row.
    return await input.tx.artifact.findUnique({
        where: { id: input.artifactId },
        select: { id: true },
    }) === null;
}

function isExactPlainPackageAssetArchive(input: Readonly<{
    descriptor: PluginReleaseFactsV1["packageAssetArchive"];
    envelope: Readonly<{
        header: Uint8Array;
        body: Uint8Array;
        dataEncryptionKey: Uint8Array;
    }>;
}>): boolean {
    if (!isPlainArtifactDataKeyBytes(input.envelope.dataEncryptionKey)) {
        // E2EE archive bytes are intentionally opaque to the server. Their
        // canonical verification remains at the Account Artifact opener.
        return true;
    }
    const header = decodePlainArtifactStoredContent(
        privacyKit.encodeBase64(copyArtifactBytes(input.envelope.header)),
    );
    const bodyEnvelope = decodePlainArtifactStoredContent(
        privacyKit.encodeBase64(copyArtifactBytes(input.envelope.body)),
    );
    const encodedBody = readArtifactArchiveBodyString(bodyEnvelope);
    const body = encodedBody
        ? decodePackageAssetArchiveBodyV1(encodedBody)
        : null;
    return header !== null
        && body !== null
        && openPackageAssetArchiveV1({
            expectedDescriptor: input.descriptor,
            header,
            body,
        }) !== null;
}

function isExactPlainUiArtifactArchive(input: Readonly<{
    pluginId: string;
    slot: PluginUiReleaseSlotV1;
    envelope: Readonly<{
        header: Uint8Array;
        body: Uint8Array;
        dataEncryptionKey: Uint8Array;
    }>;
}>): boolean {
    if (!isPlainArtifactDataKeyBytes(input.envelope.dataEncryptionKey)) {
        // E2EE archive bytes are intentionally opaque to the server. Their
        // canonical verification remains at the Account Artifact opener.
        return true;
    }
    const header = decodePlainArtifactStoredContent(
        privacyKit.encodeBase64(copyArtifactBytes(input.envelope.header)),
    );
    const bodyEnvelope = decodePlainArtifactStoredContent(
        privacyKit.encodeBase64(copyArtifactBytes(input.envelope.body)),
    );
    const encodedBody = readArtifactArchiveBodyString(bodyEnvelope);
    const body = encodedBody
        ? decodePluginUiArtifactArchiveBodyV1(encodedBody)
        : null;
    const archive = header !== null && body !== null
        ? openPluginUiArtifactArchiveV1({
            pluginId: input.pluginId,
            expectedArtifactDigest: input.slot.artifactDigest,
            header,
            body,
        })
        : null;
    return archive !== null
        && archive.artifactGraph.artifactId === input.slot.artifactId
        && archive.artifactGraph.tier === input.slot.tier
        && archive.artifactGraph.hostUiApiRange === input.slot.hostUiApiRange;
}

function artifactEnvelopeByteLength(input: Readonly<{
    header: Uint8Array;
    body: Uint8Array;
    dataEncryptionKey: Uint8Array;
}>): number {
    return input.header.byteLength
        + input.body.byteLength
        + input.dataEncryptionKey.byteLength;
}

const storedReleaseFactsSelect = {
    pluginId: true,
    version: true,
    archiveDigestSha256: true,
    normalizedManifest: true,
    collectionContracts: true,
    uiSlots: true,
    packageAssetArchive: true,
} as const satisfies Record<keyof StoredReleaseFactsRow, true>;

const storedReleaseSelect = {
    id: true,
    accountId: true,
    ...storedReleaseFactsSelect,
} as const satisfies Record<keyof StoredReleaseRow, true>;

async function resolveReleaseTx(
    tx: Tx,
    accountId: string,
    ref: Readonly<{ pluginId: string; version: string }>,
): Promise<StoredReleaseRow | null> {
    return await tx.accountPluginRelease.findUnique({
        where: {
            accountId_pluginId_version: {
                accountId,
                pluginId: ref.pluginId,
                version: ref.version,
            },
        },
        select: storedReleaseSelect,
    });
}

async function resolveStoredSlotLinkTx(
    tx: Tx,
    releaseId: string,
    slot: UiArtifactSlotCoordinates,
): Promise<StoredUiArtifactLinkWithArtifactRow | null> {
    return await tx.accountPluginUiArtifact.findUnique({
        where: {
            releaseId_contributionId_tier_platform: {
                releaseId,
                ...slotCoordinates(slot),
            },
        },
        select: {
            contributionId: true,
            tier: true,
            platform: true,
            artifactId: true,
            artifactDigest: true,
            compatibility: true,
            release: {
                select: {
                    accountId: true,
                    pluginId: true,
                    version: true,
                },
            },
            artifact: {
                select: {
                    id: true,
                    accountId: true,
                    header: true,
                    headerVersion: true,
                    body: true,
                    bodyVersion: true,
                    dataEncryptionKey: true,
                    seq: true,
                },
            },
        },
    });
}

async function resolveStoredPackageAssetLinkTx(
    tx: Tx,
    releaseId: string,
): Promise<StoredPackageAssetLinkRow | null> {
    return await tx.accountPluginRelease.findUnique({
        where: { id: releaseId },
        select: {
            accountId: true,
            pluginId: true,
            version: true,
            packageAssetArchive: true,
            packageAssetArtifactId: true,
            packageAssetArtifact: {
                select: {
                    id: true,
                    accountId: true,
                    header: true,
                    headerVersion: true,
                    body: true,
                    bodyVersion: true,
                    dataEncryptionKey: true,
                    seq: true,
                },
            },
        },
    });
}

function isStoredLinkForDeclaredSlot(
    row: StoredUiArtifactLinkRow,
    slot: PluginUiReleaseSlotV1,
): boolean {
    try {
        const stored = linkFromRow(row, slot);
        return stored.artifactDigest === slot.artifactDigest
            && stored.contributionId === slot.contributionId
            && stored.tier === slot.tier
            && stored.platform === slot.platform
            && isPluginUiReleaseSlotCompatibleWithArtifactLinkV1(slot, stored);
    } catch {
        return false;
    }
}

/** Transition reads retain immutable release authority, not active hosting intent. */
export async function qualifyPluginArtifactAccountEncryptionMigrationInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    artifactId: string;
    uiRelease: Readonly<{ pluginId: string; version: string }> | null;
    packageRelease: Readonly<{ pluginId: string; version: string }> | null;
    envelopes: readonly Readonly<{ header: Uint8Array; body: Uint8Array; dataEncryptionKey: Uint8Array }>[];
}>): Promise<ArtifactAccountEncryptionMigrationOwnershipV1 | null> {
    if ((params.uiRelease === null) === (params.packageRelease === null)) return null;
    const ref = params.uiRelease ?? params.packageRelease!;
    const release = await resolveReleaseTx(params.tx, params.accountId, ref);
    if (!release || release.accountId !== params.accountId) return null;
    try {
        if (params.packageRelease) {
            const facts = packageAssetFactsFromRow(release);
            const stored = await resolveStoredPackageAssetLinkTx(params.tx, release.id);
            const link = stored && packageAssetLinkFromRow(stored, facts.packageAssetArchive);
            if (!link || link.artifactId !== params.artifactId || stored?.accountId !== params.accountId
                || stored.pluginId !== release.pluginId || stored.version !== release.version
                || !params.envelopes.every(envelope => isExactPlainPackageAssetArchive({ descriptor: facts.packageAssetArchive, envelope }))) return null;
            return { kind: 'packageAsset', pluginId: release.pluginId, descriptor: facts.packageAssetArchive };
        }
        const facts = releaseFactsFromRow(release);
        for (const slot of facts.uiSlots) {
            const stored = await resolveStoredSlotLinkTx(params.tx, release.id, slot);
            if (stored?.artifactId !== params.artifactId) continue;
            if (!stored.artifact || stored.artifact.id !== params.artifactId || stored.artifact.accountId !== params.accountId
                || stored.release.accountId !== params.accountId || stored.release.pluginId !== release.pluginId
                || stored.release.version !== release.version || !isStoredLinkForDeclaredSlot(stored, slot)
                || !params.envelopes.every(envelope => isExactPlainUiArtifactArchive({ pluginId: release.pluginId, slot, envelope }))) return null;
            return { kind: 'pluginUi', pluginId: release.pluginId, slot };
        }
    } catch {
        return null;
    }
    return null;
}

type HostedArtifactKind = "ui" | "packageAsset";
type HostedArtifactPolicyError = "unsupported" | "notOptedIn" | "limitExceeded";

function hostedArtifactPolicyError(
    kind: HostedArtifactKind,
    error: HostedArtifactPolicyError,
): PluginAvailabilityOperationErrorCode {
    const errors = {
        ui: {
            unsupported: "plugin_ui_artifact_hosting_unsupported",
            notOptedIn: "plugin_ui_artifact_hosting_not_opted_in",
            limitExceeded: "plugin_ui_artifact_hosting_limit_exceeded",
        },
        packageAsset: {
            unsupported: "plugin_package_asset_hosting_unsupported",
            notOptedIn: "plugin_package_asset_hosting_not_opted_in",
            limitExceeded: "plugin_package_asset_hosting_limit_exceeded",
        },
    } as const;
    return errors[kind][error];
}

async function assertHostingIntentTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    version: string;
    kind: HostedArtifactKind;
}>): Promise<void> {
    const intent = await params.tx.accountPluginIntent.findUnique({
        where: {
            accountId_pluginId: {
                accountId: params.accountId,
                pluginId: params.pluginId,
            },
        },
        select: {
            desiredVersion: true,
            enabled: true,
            offlineUiHosting: true,
        },
    });
    if (
        !intent
        || intent.desiredVersion !== params.version
        || !intent.enabled
        || intent.offlineUiHosting !== "enabled"
    ) {
        throw new PluginAvailabilityOperationError(
            hostedArtifactPolicyError(params.kind, "notOptedIn"),
        );
    }
}

async function assertHostingCapacityTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    capability: Extract<PluginUiArtifactHostingCapabilityV1, { enabled: true }>;
    candidateBytes: number;
    kind: HostedArtifactKind;
}>): Promise<void> {
    if (params.candidateBytes > params.capability.maxArtifactBytes) {
        throw new PluginAvailabilityOperationError(
            hostedArtifactPolicyError(params.kind, "limitExceeded"),
        );
    }
    const { sql, identifier, bytes } = storageSql();
    const artifactBytes = sql.sql`${bytes("header")} + ${bytes("body")} + ${bytes("dataEncryptionKey")}`;
    const release = identifier("AccountPluginRelease");
    const artifact = identifier("Artifact");
    const [capacity] = await params.tx.$queryRaw<Array<{ used_bytes: unknown }>>(sql.sql`
        SELECT
            COALESCE((
                SELECT SUM(${artifactBytes})
                FROM ${release} AS release_row
                JOIN ${identifier("AccountPluginUiArtifact")} AS link
                    ON link.${identifier("releaseId")} = release_row.${identifier("id")}
                JOIN ${artifact} AS artifact_row ON artifact_row.${identifier("id")} = link.${identifier("artifactId")}
                WHERE release_row.${identifier("accountId")} = ${params.accountId}
            ), 0) + COALESCE((
                SELECT SUM(${artifactBytes})
                FROM ${release} AS release_row
                JOIN ${artifact} AS artifact_row ON artifact_row.${identifier("id")} = release_row.${identifier("packageAssetArtifactId")}
                WHERE release_row.${identifier("accountId")} = ${params.accountId}
            ), 0) AS used_bytes
    `);
    if (BigInt(String(capacity.used_bytes)) + BigInt(params.candidateBytes) > BigInt(params.capability.maxAccountBytes)) {
        throw new PluginAvailabilityOperationError(
            hostedArtifactPolicyError(params.kind, "limitExceeded"),
        );
    }
}

type StoredMaterializationRow = Readonly<{
    serverIdentityId: string;
    machineId: string;
    materializationId: string;
    pluginId: string;
    version: string;
    sourceClass: string;
    portableRelease: boolean;
    archiveDigestSha256: string | null;
    uiArtifacts: unknown;
    enabled: boolean;
    trustState: string;
    observedAt: Date;
}>;

const storedMaterializationRowSelect = {
    serverIdentityId: true,
    machineId: true,
    materializationId: true,
    pluginId: true,
    version: true,
    sourceClass: true,
    portableRelease: true,
    archiveDigestSha256: true,
    uiArtifacts: true,
    enabled: true,
    trustState: true,
    observedAt: true,
} satisfies Record<keyof StoredMaterializationRow, true>;

const INVENTORY_TRANSACTION_CLASS = "plugin-availability.inventory";

function readInventoryStatement<T>(
    statement: "account" | "machines" | "packed-installations" | "installations" | "releases",
    read: () => Promise<T>,
    count: (rows: T) => number,
): Promise<T> {
    return hasWebLatencyDriverStatements()
        ? timeWebLatencyPhase(`db.${INVENTORY_TRANSACTION_CLASS}.${statement}`, read, undefined, undefined, rows => ({ rowCount: count(rows) }))
        : read();
}

// Transport identical JSONB slot sets once through the PostgreSQL driver. Every
// Machine still has its exact scalar row, with the original database ordering.
async function readPackedPostgresMaterializationRows(
    tx: Tx,
    accountId: string,
    machineIds: readonly string[],
): Promise<StoredMaterializationRow[]> {
    const { sql, identifier } = storageSql();
    const columns = Object.keys(storedMaterializationRowSelect);
    const facts = columns.filter(field => field !== "uiArtifacts" && field !== "observedAt");
    type RowFacts = Omit<StoredMaterializationRow, "uiArtifacts" | "observedAt"> & { ordinal: number; observedAt: string };
    const groups = await readInventoryStatement("packed-installations", () => tx.$queryRaw<{ facts: string; uiArtifacts: unknown }[]>(sql.sql`
        SELECT m."uiArtifacts", json_agg(row_to_json(facts))::text AS facts
        FROM (
            SELECT ${sql.join(columns.map(field => identifier(field)))},
                row_number() OVER (ORDER BY "pluginId", "materializationId") AS ordinal
            FROM "PluginMachineMaterialization"
            WHERE "accountId" = ${accountId} AND "machineId" = ANY(${machineIds})
        ) AS m
        CROSS JOIN LATERAL (
            SELECT ${sql.join(facts.map(field => sql.sql`m.${identifier(field)}`))},
                m.ordinal, m."observedAt" AT TIME ZONE 'UTC' AS "observedAt"
        ) AS facts
        GROUP BY m."uiArtifacts"
    `), groups => groups.length);
    const unpackStarted = hasWebLatencyDriverStatements() ? performance.now() : undefined;
    const rows: StoredMaterializationRow[] = [];
    for (const group of groups) {
        const entries: RowFacts[] = JSON.parse(group.facts);
        for (const { ordinal, observedAt, ...facts } of entries) {
            rows[ordinal - 1] = { ...facts, uiArtifacts: group.uiArtifacts, observedAt: new Date(observedAt) };
        }
    }
    if (unpackStarted !== undefined) recordWebLatencyPhase(`db.${INVENTORY_TRANSACTION_CLASS}.unpack`,
        performance.now() - unpackStarted, undefined, { rowCount: rows.length });
    return rows;
}

function materializationInputFromRow(row: StoredMaterializationRow) {
    return {
        serverIdentityId: row.serverIdentityId,
        machineId: row.machineId,
        materializationId: row.materializationId,
        pluginId: row.pluginId,
        version: row.version,
        sourceClass: row.sourceClass,
        portableRelease: row.portableRelease,
        ...(row.archiveDigestSha256 === null
            ? {}
            : { archiveDigestSha256: row.archiveDigestSha256 }),
        uiArtifacts: row.uiArtifacts,
        enabled: row.enabled,
        trustState: row.trustState,
        observedAt: row.observedAt.getTime(),
    };
}

function materializationFromRow(row: StoredMaterializationRow) {
    return PluginMachineMaterializationV1Schema.parse(materializationInputFromRow(row));
}

/** Project the output of the authenticated report writer. Detect retained pre-slot rows by their old envelope. */
function projectStoredMaterialization(row: StoredMaterializationRow): PluginMachineMaterializationV1 | null {
    if (
        (row.portableRelease && !PluginAvailabilityPortableReleaseSourceClassV1Schema.safeParse(row.sourceClass).success)
        || !Array.isArray(row.uiArtifacts)
        || row.uiArtifacts.some((artifact: unknown) => (
            artifact === null || typeof artifact !== "object"
            || !("artifactId" in artifact) || typeof artifact.artifactId !== "string"
            || !("hostUiApiRange" in artifact) || typeof artifact.hostUiApiRange !== "string"
        ))
    ) {
        return null;
    }
    // All other fields come from the validated replacement writer and typed database columns.
    return materializationInputFromRow(row) as PluginMachineMaterializationV1;
}

function safeMaterializationFromRow(row: StoredMaterializationRow) {
    return PluginMachineMaterializationV1Schema.safeParse(materializationInputFromRow(row));
}

function materializationSemanticSigningInput(
    materialization: PluginMachineMaterializationV1,
): string {
    const { observedAt: _observedAt, ...semanticMaterialization } = projectPluginMachineMaterializationReportFactsV1(materialization);
    return createCanonicalJsonSigningInput(semanticMaterialization);
}

/**
 * Reconciles one complete replacement through the same semantic comparison
 * used for both snapshot equality and per-plugin hints. Only persisted facts
 * participate; live daemon declarations do not round-trip through these rows.
 * `observedAt` records when the current semantic row was first observed; a
 * fresh reporter timestamp alone does not replace that provenance.
 */
function reconcileMaterializationReplacement(input: Readonly<{
    current: readonly PluginMachineMaterializationV1[];
    next: PluginMachineMaterializationSnapshotV1;
}>): Readonly<{
    snapshot: PluginMachineMaterializationSnapshotV1;
    changedPluginIds: readonly string[];
}> {
    // Stored rows came from a normalized report and carry the Home that
    // accepted it. Compare that Home as a fact when the Machine reports again.
    const currentByMaterializationId = new Map(
        input.current.map((row) => [row.materializationId, row]),
    );
    const nextByMaterializationId = new Map(
        input.next.materializations.map((row) => [row.materializationId, row]),
    );
    const changedPluginIds = new Set<string>();
    const reconciledMaterializations = input.next.materializations.map((nextRow) => {
        const currentRow = currentByMaterializationId.get(nextRow.materializationId);
        if (
            currentRow !== undefined
            && materializationSemanticSigningInput(currentRow)
                === materializationSemanticSigningInput(nextRow)
        ) {
            return Object.freeze({ ...nextRow, observedAt: currentRow.observedAt });
        }
        return nextRow;
    });

    for (const [materializationId, currentRow] of currentByMaterializationId) {
        const nextRow = nextByMaterializationId.get(materializationId);
        if (
            nextRow === undefined
            || materializationSemanticSigningInput(currentRow)
                !== materializationSemanticSigningInput(nextRow)
        ) {
            changedPluginIds.add(currentRow.pluginId);
            if (nextRow !== undefined) changedPluginIds.add(nextRow.pluginId);
        }
    }
    for (const [materializationId, nextRow] of nextByMaterializationId) {
        if (!currentByMaterializationId.has(materializationId)) {
            changedPluginIds.add(nextRow.pluginId);
        }
    }
    return {
        snapshot: { ...input.next, materializations: reconciledMaterializations },
        changedPluginIds: [...changedPluginIds].sort(comparePluginIds),
    };
}

const releaseCorrespondenceSelect = {
    pluginId: true,
    version: true,
    archiveDigestSha256: true,
    uiSlots: true,
} as const;

function releaseCorrespondenceFactsFromRow(
    row: Pick<StoredReleaseRow, keyof typeof releaseCorrespondenceSelect>,
): Parameters<typeof isExactPluginMachineMaterializationReleaseCorrespondenceV1>[1] {
    if (!Array.isArray(row.uiSlots)) {
        throw new PluginAvailabilityOperationError("plugin_release_content_conflict");
    }
    return {
        ref: { pluginId: row.pluginId, version: row.version },
        archiveDigestSha256: PluginUiArtifactDigestV1Schema.parse(row.archiveDigestSha256),
        uiSlots: row.uiSlots.map(slot => PluginUiReleaseSlotV1Schema.parse(slot)),
    };
}

/**
 * Availability keeps immutable release facts at the Account release owner.
 * A portable machine report becomes claimable only when its exact installed
 * coordinate and UI slots correspond to the immutable Account release.
 */
async function hasExactAccountReleaseCorrespondenceTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    materialization: PluginMachineMaterializationV1;
}>): Promise<boolean> {
    if (!input.materialization.portableRelease) {
        return false;
    }
    const release = await input.tx.accountPluginRelease.findUnique({
        where: {
            accountId_pluginId_version: {
                accountId: input.accountId,
                pluginId: input.materialization.pluginId,
                version: input.materialization.version,
            },
        },
        select: releaseCorrespondenceSelect,
    });
    if (!release) return false;
    try {
        return isExactPluginMachineMaterializationReleaseCorrespondenceV1(
            input.materialization,
            releaseCorrespondenceFactsFromRow(release),
        );
    } catch {
        return false;
    }
}

export type CurrentClaimablePluginMachineMaterialization =
    | Readonly<{
        kind: "current";
        materialization: PluginMachineMaterializationV1;
        /**
         * Identity of the declaration this materialization executes: the
         * portable release archive digest, or the claimed manifest digest of
         * a release-less intent.
         */
        declarationDigestSha256: PluginUiArtifactDigestV1;
        machineInstallationId: string;
        pluginMaterializationRevision: bigint | null;
        /** Included for release-less resolutions so same-tx declaration readers reuse the fetched row. */
        declarationIntent?: DeclarationIntentIdentity;
    }>
    | Readonly<{ kind: "notCurrent" }>;

/**
 * A daemon-selected (bundled/development) materialization has no portable
 * release. It is claimable only while the Account intent is a release-less
 * claim whose declaration names this exact version; a present-user release
 * selection displaces the claim.
 */
function releaseLessDeclarationDigestForMaterialization(
    materialization: PluginMachineMaterializationV1,
    intent: Readonly<{ desiredVersion: string | null; releaseLessDeclaration: unknown }> | null | undefined,
): PluginUiArtifactDigestV1 | null {
    if (materialization.portableRelease) return null;
    if (!intent || intent.desiredVersion !== null) return null;
    const declaration = readReleaseLessDeclarationListSummary(intent.releaseLessDeclaration, materialization.pluginId,
        { machineId: materialization.machineId }).currentDeclaration;
    return declaration?.manifestVersion === materialization.version
        ? declaration.manifestDigestSha256
        : null;
}

type ClaimableMachineRowV1 = Readonly<{
    pluginMaterializationRevision: bigint | null;
    operationProtocolCapabilities: unknown;
    operationProtocolCapabilitiesRevision: number | null;
    revokedAt: Date | null;
    replacedByMachineId: string | null;
}>;

function isClaimableMachineRowV1(
    machine: ClaimableMachineRowV1 | null,
    requiredMachineOperationCapability?: MachineOperationProtocolCapabilityNameV1,
    retainedInstallation = false,
): machine is ClaimableMachineRowV1 & { pluginMaterializationRevision: bigint } {
    return machine !== null
        && machine.pluginMaterializationRevision !== null
        && (retainedInstallation || classifyMachineAvailabilityState(machine) === "available")
        && (
            requiredMachineOperationCapability === undefined
            || (
                typeof machine.operationProtocolCapabilitiesRevision === "number"
                && machine.operationProtocolCapabilitiesRevision >= 1
                && supportsMachineOperationProtocolCapabilityV1(
                    machine.operationProtocolCapabilities,
                    requiredMachineOperationCapability,
                )
            )
        );
}

/**
 * Classifies every current materialization for one authenticated machine
 * installation with a fixed number of database queries. Consumers that select
 * work across materializations use this projection instead of re-running the
 * exact currentness reader once per candidate. A consumer of one plugin scopes
 * the database read before loading or parsing other plugins' declarations.
 */
type ClaimableMaterializationTarget = Readonly<{
    machineId: string;
    machineInstallationId: string;
    pluginId?: string;
}>;

export async function resolveCurrentClaimablePluginMachineMaterializationsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    serverIdentityId: string;
    version?: string;
    requiredMachineOperationCapability?: MachineOperationProtocolCapabilityNameV1;
    /** An admitted row reads what its exact installation published; admission owns lifecycle. */
    retainedInstallation?: boolean;
}> & (ClaimableMaterializationTarget & Readonly<{ orderByMaterializationId?: true }>
    | Readonly<{ targets: readonly ClaimableMaterializationTarget[] }>)): Promise<readonly (PluginMachineMaterializationV1 & { machineInstallationId: string })[]> {
    const targets = [...new Map(('targets' in params ? params.targets : [params]).map(target =>
        [JSON.stringify([target.machineId, target.machineInstallationId, target.pluginId]), target])).values()];
    if (targets.length === 0) return [];
    const machineSelect = {
            id: true, installationId: true,
            pluginMaterializationRevision: true,
            operationProtocolCapabilities: true,
            operationProtocolCapabilitiesRevision: true,
            revokedAt: true,
            replacedByMachineId: true,
    } as const;
    let currentTargets: readonly ClaimableMaterializationTarget[];
    if ('targets' in params) {
        const machines = [];
        for (const chunk of portableQueryChunks({ values: targets, bindingsPerValue: 2, fixedBindings: 2 })) {
            machines.push(...await params.tx.machine.findMany({ where: { accountId: params.accountId,
                OR: chunk.map(target => ({ id: target.machineId, installationId: target.machineInstallationId })) }, select: machineSelect }));
        }
        const currentInstallations = new Set(machines.filter(machine => isClaimableMachineRowV1(machine,
            params.requiredMachineOperationCapability, params.retainedInstallation)).map(machine => JSON.stringify([machine.id, machine.installationId])));
        currentTargets = targets.filter(target => currentInstallations.has(JSON.stringify([target.machineId, target.machineInstallationId])));
    } else {
        const machine = await params.tx.machine.findFirst({ where: { accountId: params.accountId,
            id: params.machineId, installationId: params.machineInstallationId }, select: machineSelect });
        currentTargets = isClaimableMachineRowV1(machine, params.requiredMachineOperationCapability, params.retainedInstallation) ? [params] : [];
    }
    if (currentTargets.length === 0) return [];

    const installationsByMachineId = new Map(currentTargets.map(target => [target.machineId, target.machineInstallationId]));
    const rows = [];
    // Account, Home, enabled, trust and Prisma pagination accompany each
    // exact Machine/plugin pair; transport chunks never limit domain results.
    for (const chunk of portableQueryChunks({ values: currentTargets, bindingsPerValue: 2,
        fixedBindings: 5 + (params.version === undefined ? 0 : 1) })) {
        rows.push(...await params.tx.pluginMachineMaterialization.findMany({
        where: {
            accountId: params.accountId,
            serverIdentityId: params.serverIdentityId,
            ...('targets' in params ? { OR: chunk.map(target => ({ machineId: target.machineId,
                ...(target.pluginId === undefined ? {} : { pluginId: target.pluginId }) })) }
                : { machineId: params.machineId, ...(params.pluginId === undefined ? {} : { pluginId: params.pluginId }) }),
            ...(params.version === undefined ? {} : { version: params.version }),
            enabled: true,
            trustState: "trusted",
        },
        ...('targets' in params || !params.orderByMaterializationId ? {} : { orderBy: { materializationId: 'asc' } }),
        select: {
            serverIdentityId: true,
            machineId: true,
            materializationId: true,
            pluginId: true,
            version: true,
            sourceClass: true,
            portableRelease: true,
            archiveDigestSha256: true,
            uiArtifacts: true,
            enabled: true,
            trustState: true,
            observedAt: true,
        },
        }));
    }
    if (rows.length === 0) return [];

    const portableRows = rows.filter((row) => row.portableRelease);
    const nonPortablePluginIds = [...new Set(rows.flatMap((row) => (
        row.portableRelease ? [] : [row.pluginId]
    )))];
    const intents = await readDeclarationIntentIdentitiesTx(params.tx, params.accountId, nonPortablePluginIds);
    const intentsByPluginId = new Map(intents.map((intent) => [intent.pluginId, intent] as const));
    const releases = [];
    const releaseRefs = [...new Map(portableRows.map(row => [`${row.pluginId}\0${row.version}`, row])).values()];
    for (const refs of portableQueryChunks({ values: releaseRefs, bindingsPerValue: 2, fixedBindings: 2 })) {
        releases.push(...await params.tx.accountPluginRelease.findMany({
        where: {
            accountId: params.accountId,
            OR: refs.map((row) => ({ pluginId: row.pluginId, version: row.version })),
        },
        select: releaseCorrespondenceSelect,
        }));
    }
    const releasesByRef = new Map(
        releases.map((release) => [`${release.pluginId}\0${release.version}`, release] as const),
    );
    return [...new Map(rows.map(row => [JSON.stringify([row.machineId, row.materializationId]), row])).values()].flatMap((row) => {
        try {
            const machineInstallationId = installationsByMachineId.get(row.machineId);
            if (machineInstallationId === undefined) return [];
            const materialization = { ...materializationFromRow(row), machineInstallationId };
            if (!materialization.portableRelease) {
                return releaseLessDeclarationDigestForMaterialization(
                    materialization,
                    intentsByPluginId.get(materialization.pluginId),
                ) === null ? [] : [materialization];
            }
            const release = releasesByRef.get(`${row.pluginId}\0${row.version}`);
            return release
                && isExactPluginMachineMaterializationReleaseCorrespondenceV1(
                    materialization,
                    releaseCorrespondenceFactsFromRow(release),
                )
                ? [materialization]
                : [];
        } catch {
            return [];
        }
    });
}

/**
 * Revalidates the machine installation and its exact current Availability row
 * within the caller's transaction. Consumers use this for admission only;
 * this owner deliberately does not choose an execution source or target.
 */
export async function resolveCurrentClaimablePluginMachineMaterializationTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    serverIdentityId: string;
    machineId: string;
    /** Exact callers bind their installation. Legacy routing resolves the live installation here. */
    machineInstallationId?: string;
    materializationId: string;
    pluginId: string;
    /** Exact release holders supply their version. Occurrence callers use the selected row's version. */
    version?: string;
    requirePersistentMachine?: true;
    requiredMachineOperationCapability?: MachineOperationProtocolCapabilityNameV1;
}>): Promise<CurrentClaimablePluginMachineMaterialization> {
    const { sql, identifier } = storageSql();
    const installation = params.machineInstallationId === undefined
        ? sql.sql`m.${identifier("installationId")} IS NOT NULL`
        : sql.sql`m.${identifier("installationId")} = ${params.machineInstallationId}`;
    // Machine admission and its materialization must describe the same installation snapshot.
    const [row] = await params.tx.$queryRaw<(Omit<StoredMaterializationRow, "enabled" | "portableRelease">
        & Omit<ClaimableMachineRowV1, "pluginMaterializationRevision"> & {
        installationId: string;
        enabled: boolean | number | bigint;
        portableRelease: boolean | number | bigint;
        pluginMaterializationRevision: bigint | number | string | null;
    })[]>(sql.sql`
        SELECT ${sql.join(Object.keys(storedMaterializationRowSelect).map(name => sql.sql`p.${identifier(name)}`))},
            m.${identifier("installationId")}, m.${identifier("pluginMaterializationRevision")},
            m.${identifier("operationProtocolCapabilities")}, m.${identifier("operationProtocolCapabilitiesRevision")},
            m.${identifier("revokedAt")}, m.${identifier("replacedByMachineId")}
        FROM ${identifier("PluginMachineMaterialization")} p
        JOIN ${identifier("Machine")} m ON m.id = p.${identifier("machineId")} AND m.${identifier("accountId")} = p.${identifier("accountId")}
        WHERE p.${identifier("accountId")} = ${params.accountId} AND p.${identifier("machineId")} = ${params.machineId}
            AND p.${identifier("serverIdentityId")} = ${params.serverIdentityId} AND p.${identifier("materializationId")} = ${params.materializationId}
            AND p.${identifier("pluginId")} = ${params.pluginId} AND ${installation}
            ${params.version === undefined ? sql.empty : sql.sql`AND p.version = ${params.version}`}
            ${params.requirePersistentMachine ? sql.sql`AND m.kind = ${persistentMachineWhere.kind}` : sql.empty}
    `);
    if (!row) return { kind: "notCurrent" };
    const machine = {
        ...row,
        pluginMaterializationRevision: row.pluginMaterializationRevision === null ? null : BigInt(row.pluginMaterializationRevision),
    };
    if (!isClaimableMachineRowV1(machine, params.requiredMachineOperationCapability)) return { kind: "notCurrent" };
    const { pluginMaterializationRevision } = machine;

    let materialization: PluginMachineMaterializationV1;
    try {
        materialization = materializationFromRow({ ...row, enabled: Boolean(row.enabled), portableRelease: Boolean(row.portableRelease) });
    } catch {
        return { kind: "notCurrent" };
    }
    if (!materialization.enabled || materialization.trustState !== "trusted") {
        return { kind: "notCurrent" };
    }
    if (!materialization.portableRelease) {
        const [intent] = await readDeclarationIntentIdentitiesTx(params.tx, params.accountId, [materialization.pluginId]);
        const declarationDigestSha256 = releaseLessDeclarationDigestForMaterialization(
            materialization,
            intent,
        );
        return declarationDigestSha256 === null
            ? { kind: "notCurrent" }
            : {
                kind: "current",
                materialization,
                declarationDigestSha256,
                machineInstallationId: row.installationId,
                pluginMaterializationRevision,
                ...(intent ? { declarationIntent: intent } : {}),
            };
    }
    if (
        materialization.archiveDigestSha256 !== undefined
        && await hasExactAccountReleaseCorrespondenceTx({
            tx: params.tx,
            accountId: params.accountId,
            materialization,
        })
    ) {
        return {
            kind: "current",
            materialization,
            declarationDigestSha256: materialization.archiveDigestSha256,
            machineInstallationId: row.installationId,
            pluginMaterializationRevision,
        };
    }
    return { kind: "notCurrent" };
}

export type PluginAvailabilityOperations = Readonly<{
    readRelease(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityReleaseReadActionOutputV1>;
    publishRelease(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityReleasePublishActionOutputV1>;
    reportMaterializations(input: Readonly<{
        accountId: string;
        publisherMachineId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityMaterializationsReportActionOutputV1>;
    readMaterializations(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityMaterializationsReadActionOutputV1>;
    listIntentIds(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityIntentsListActionOutputV1>;
    readIntent(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityIntentReadActionOutputV1>;
    setIntent(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityIntentSetActionOutputV1>;
    claimCollectionWriters(input: Readonly<{
        accountId: string;
        input: unknown;
        publisher?: VerifiedPluginInstallationPublisher;
        decodedJson?: true;
    }>): Promise<PluginAvailabilityCollectionWritersClaimActionOutputV1>;
    claimCollectionWritersBatch(input: Readonly<{
        accountId: string;
        input: unknown;
        publisher?: VerifiedPluginInstallationPublisher;
        decodedJson?: true;
    }>): Promise<PluginAvailabilityCollectionWritersClaimBatchOutputV1>;
    publishUiArtifact(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityUiArtifactPublishActionOutputV1>;
    readUiArtifact(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityUiArtifactReadActionOutputV1>;
    publishPackageAsset(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityPackageAssetPublishActionOutputV1>;
    readPackageAsset(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityPackageAssetReadActionOutputV1>;
    removePackageAsset(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityPackageAssetRemoveActionOutputV1>;
    issueBrowserArtifactFrame(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityUiArtifactBrowserFrameIssueActionOutputV1>;
    readBrowserArtifactFrame(input: Readonly<{
        capability: string;
        requestPath: string;
        request: Readonly<{
            protocol?: unknown;
            host?: unknown;
        }>;
    }>): Promise<PluginAvailabilityBrowserArtifactFrameResponse>;
    removeUiArtifact(input: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityUiArtifactRemoveActionOutputV1>;
}>;

/** Manifest-carrying writer claims in flight in this process (see claimCollectionWriters). */
let manifestClaimsInFlight = 0;

export function createPluginAvailabilityOperations(options: Readonly<{
    resolveHostingCapability?: () => Awaitable<PluginUiArtifactHostingCapabilityV1>;
    resolveServerIdentityId?: () => Promise<string>;
}> = {}): PluginAvailabilityOperations {
    const resolveConfiguredHostingCapability = options.resolveHostingCapability
        ?? (() => resolvePluginUiArtifactHostingCapability(process.env));
    const resolveHostingCapability = async (): Promise<PluginUiArtifactHostingCapabilityV1> => (
        PluginUiArtifactHostingCapabilityV1Schema.parse(
            await resolveConfiguredHostingCapability(),
        )
    );
    const resolveServerIdentityId =
        options.resolveServerIdentityId ?? getOrCreateServerIdentityId;
    // Content-addressed LRU keyed strictly by immutable (accountArtifactId, artifactDigest).
    // No time TTL: every readBrowserArtifactFrame still executes the live metadata-only
    // inReadSnapshot check first so revocation/removal/mode-change takes effect immediately.
    const browserArtifactFrameCache = createBrowserArtifactFrameLru(
        BROWSER_ARTIFACT_FRAME_CACHE_MAX_ENTRIES,
        BROWSER_ARTIFACT_FRAME_CACHE_MAX_BYTES,
    );

    async function readRelease(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityReleaseReadActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityReleaseReadActionInputV1Schema, params.input);
        const { sql, identifier } = storageSql();
        return await inReadSnapshot(async (tx) => {
            // One committed statement gives both the cursor and the optional release.
            const [row] = await tx.$queryRaw<Array<
                { availability_cursor: bigint | number } & (StoredReleaseRow | { id: null })
            >>(sql.sql`
                SELECT account_row.seq AS availability_cursor,
                    ${sql.join(Object.keys(storedReleaseSelect).map(field => sql.sql`release_row.${identifier(field)}`))}
                FROM ${identifier("Account")} AS account_row
                LEFT JOIN ${identifier("AccountPluginRelease")} AS release_row
                    ON release_row.${identifier("accountId")} = account_row.id
                   AND release_row.${identifier("pluginId")} = ${input.release.pluginId}
                   AND release_row.version = ${input.release.version}
                WHERE account_row.id = ${params.accountId}
            `);
            if (!row) throw new PluginAvailabilityOperationError("plugin_account_not_found");
            if (row.id === null) throw new PluginAvailabilityOperationError("plugin_release_not_found");
            return {
                availabilityCursor: Number(row.availability_cursor),
                facts: releaseFactsFromRow(row),
            };
        }, { singleStatementRead: true });
    }

    async function publishRelease(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityReleasePublishActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityReleasePublishActionInputV1Schema, params.input);
        const facts = snapshotPluginReleaseFactsV1(input.facts);

        const publish = async (tx: Tx): Promise<PluginAvailabilityReleasePublishActionOutputV1> => {
            await materializeReleaseCollectionContractsTx(tx, facts);
            const existing = await resolveReleaseTx(tx, params.accountId, facts.ref);
            if (existing) {
                const stored = releaseFactsFromRow(existing);
                const uiSlots = mergePluginReleaseUiSlotsV1(stored, facts);
                if (!uiSlots) {
                    throw new PluginAvailabilityOperationError(
                        "plugin_release_content_conflict",
                    );
                }
                if (uiSlots.some((slot, index) => slot !== stored.uiSlots[index])) {
                    await tx.accountPluginRelease.update({
                        where: { id: existing.id },
                        data: { uiSlots: toPrismaJson(uiSlots) },
                    });
                    await markAvailabilityChangedTx(tx, params.accountId, facts.ref.pluginId);
                }
                return { facts: snapshotPluginReleaseFactsV1({ ...facts, uiSlots }), outcome: "rejoined" };
            }

            await tx.accountPluginRelease.create({
                data: {
                    accountId: params.accountId,
                    pluginId: facts.ref.pluginId,
                    version: facts.ref.version,
                    archiveDigestSha256: facts.archiveDigestSha256,
                    normalizedManifest: toPrismaJson(facts.normalizedManifest),
                    collectionContracts: toPrismaJson(facts.collectionContracts),
                    uiSlots: toPrismaJson(facts.uiSlots),
                    packageAssetArchive: toPrismaJson(facts.packageAssetArchive),
                },
            });
            await markAvailabilityChangedTx(tx, params.accountId, facts.ref.pluginId);
            return { facts, outcome: "created" };
        };

        try {
            return await inTx(publish);
        } catch (error) {
            if (!isPrismaErrorCode(error, "P2002")) throw error;
            // The concurrent first publication won; rejoin it through the one decision.
            return await inTx(publish);
        }
    }

    async function reportMaterializations(params: Readonly<{
        accountId: string;
        publisherMachineId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityMaterializationsReportActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityMaterializationsReportActionInputV1Schema, params.input);
        const snapshot = normalizePluginMachineMaterializationSnapshotV1(input.snapshot);
        if (snapshot.machineId !== params.publisherMachineId) {
            throw new PluginAvailabilityOperationError(
                "plugin_materialization_machine_mismatch",
            );
        }
        const serverIdentityId = await resolveServerIdentityId();
        if (snapshot.serverIdentityId !== serverIdentityId) {
            throw new PluginAvailabilityOperationError(
                "plugin_materialization_server_identity_mismatch",
            );
        }

        return await inTx(async (tx) => {
            const readRevision = async () => {
                const machine = await tx.machine.findFirst({
                    where: {
                        accountId: params.accountId,
                        id: params.publisherMachineId,
                    },
                    select: { pluginMaterializationRevision: true },
                });
                if (!machine) {
                    throw new PluginAvailabilityOperationError(
                        "plugin_materialization_machine_mismatch",
                    );
                }
                return machine.pluginMaterializationRevision;
            };
            const observedRevision = await readRevision();
            const currentRows = await tx.pluginMachineMaterialization.findMany({
                where: {
                    accountId: params.accountId,
                    machineId: params.publisherMachineId,
                },
                select: {
                    serverIdentityId: true,
                    machineId: true,
                    materializationId: true,
                    pluginId: true,
                    version: true,
                    sourceClass: true,
                    portableRelease: true,
                    archiveDigestSha256: true,
                    uiArtifacts: true,
                    enabled: true,
                    trustState: true,
                    observedAt: true,
                },
            });
            const currentRevision = observedRevision === null
                ? null
                : Number(observedRevision);
            const parsedCurrentRows = currentRows.map((row) => ({
                row,
                parsed: safeMaterializationFromRow(row),
            }));
            const unreadablePluginIds = new Set(parsedCurrentRows
                .filter((entry) => !entry.parsed.success)
                .map((entry) => entry.row.pluginId));
            const currentMaterializations = parsedCurrentRows.flatMap((entry) => (
                entry.parsed.success ? [entry.parsed.data] : []
            ));
            // Persisted materializations are a refreshable daemon projection.
            // Do not interpret a superseded or corrupt row shape, but also do
            // not let it prevent the current authenticated full-body producer
            // from replacing it after the existing report CAS is satisfied.
            if (
                unreadablePluginIds.size > 0
                && input.expectedRevision !== currentRevision
            ) {
                return { revision: currentRevision, outcome: "conflict" };
            }
            const replacement = reconcileMaterializationReplacement({
                current: currentMaterializations,
                next: snapshot,
            });
            if (
                unreadablePluginIds.size === 0
                && currentRevision !== null
                && replacement.changedPluginIds.length === 0
            ) {
                // A peer report may commit between the revision and body reads.
                // Rejoins stay write-free but must describe one coherent body.
                const latestRevision = await readRevision();
                if (latestRevision !== observedRevision) {
                    return { revision: latestRevision === null ? null : Number(latestRevision), outcome: "conflict" };
                }
                return { revision: currentRevision, outcome: "rejoined" };
            }
            if (input.expectedRevision !== currentRevision) {
                return { revision: currentRevision, outcome: "conflict" };
            }
            const nextRevision = (currentRevision ?? 0) + 1;
            // Claim this Machine revision before touching its body or dependent
            // status rows. This row CAS excludes peer reporters without making
            // unrelated Account cursor publications invalidate the transaction.
            const claimed = await tx.machine.updateMany({
                where: {
                    accountId: params.accountId,
                    id: params.publisherMachineId,
                    pluginMaterializationRevision: observedRevision,
                },
                data: { pluginMaterializationRevision: BigInt(nextRevision) },
            });
            if (claimed.count !== 1) {
                const latestRevision = await readRevision();
                return { revision: latestRevision === null ? null : Number(latestRevision), outcome: "conflict" };
            }

            const retainedMaterializationIds = new Set(
                replacement.snapshot.materializations.map((row) => row.materializationId),
            );
            const replacedMaterializationIds = currentRows
                .map((row) => row.materializationId)
                .filter((materializationId) => !retainedMaterializationIds.has(materializationId));
            if (replacedMaterializationIds.length > 0) {
                await tx.automationEventSourceStatus.deleteMany({
                    where: {
                        reporterMachineId: params.publisherMachineId,
                        reporterMaterializationId: { in: replacedMaterializationIds },
                    },
                });
                await tx.automationEventSourceCatalogStatus.deleteMany({
                    where: {
                        accountId: params.accountId,
                        reporterMachineId: params.publisherMachineId,
                        reporterMaterializationId: { in: replacedMaterializationIds },
                    },
                });
            }
            await tx.pluginMachineMaterialization.deleteMany({
                where: {
                    accountId: params.accountId,
                    machineId: params.publisherMachineId,
                },
            });
            if (replacement.snapshot.materializations.length > 0) {
                await tx.pluginMachineMaterialization.createMany({
                    data: replacement.snapshot.materializations.map((row) => ({
                        accountId: params.accountId,
                        serverIdentityId: row.serverIdentityId,
                        machineId: row.machineId,
                        materializationId: row.materializationId,
                        pluginId: row.pluginId,
                        version: row.version,
                        sourceClass: row.sourceClass,
                        portableRelease: row.portableRelease,
                        archiveDigestSha256: row.archiveDigestSha256 ?? null,
                        uiArtifacts: toPrismaJson(row.uiArtifacts),
                        enabled: row.enabled,
                        trustState: row.trustState,
                        observedAt: new Date(row.observedAt),
                    })),
                });
            }
            const changedPluginIds = new Set([
                ...replacement.changedPluginIds,
                ...unreadablePluginIds,
            ]);
            const orderedChanges = [...changedPluginIds].sort(comparePluginIds);
            if (getDbProviderFromEnv(process.env, "postgres") === "sqlite") {
                await yieldToEventLoop();
                markSqlitePluginAvailabilityChanges(tx, params.accountId, orderedChanges.map(availabilityChangeHint));
            } else {
                for (const pluginId of orderedChanges) await markAvailabilityChangedTx(tx, params.accountId, pluginId);
            }
            return { revision: nextRevision, outcome: "replaced" };
        });
    }

    async function readMaterializations(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityMaterializationsReadActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityMaterializationsReadActionInputV1Schema, params.input);
        const coordinate = ({ pluginId, version }: Pick<PluginMachineMaterializationV1, 'pluginId' | 'version'>) => `${pluginId}\0${version}`;
        // A reader naming its plugins gets only their rows: Session start needs a few
        // supplying plugins, not every installation on every Account Machine.
        const pluginFilter = input.pluginIds ? { pluginId: { in: [...input.pluginIds] } } : {};
        const serverIdentityId = await resolveServerIdentityId();
        // The cursor fences the whole UI projection, so it and its inventory
        // must come from one committed snapshot.
        const { availabilityCursor, machines, releaseRows } = await withWebLatencyDriverStatements(() => inReadSnapshot(async (tx) => {
            const account = await readInventoryStatement("account", () => tx.account.findUnique({
                where: { id: params.accountId },
                select: { seq: true },
            }), account => account ? 1 : 0);
            if (!account) {
                throw new PluginAvailabilityOperationError("plugin_account_not_found");
            }
            const currentMachines = await readInventoryStatement("machines", () => tx.machine.findMany({
                // Only machines the claim path would accept (`isClaimableMachineRowV1`).
                where: {
                    accountId: params.accountId,
                    pluginMaterializationRevision: { not: null },
                    revokedAt: null,
                    replacedByMachineId: null,
                },
                select: { id: true },
                orderBy: { id: "asc" },
            }), machines => machines.length);
            // Every admitted Machine belongs to this Account. Bind it once so
            // PostgreSQL can use the Account/plugin order of the existing index.
            const machineIds = currentMachines.map(machine => machine.id);
            let materializationRows: readonly StoredMaterializationRow[] = [];
            if (machineIds.length > 0) {
                materializationRows = !input.pluginIds && getDbProviderFromEnv(process.env, "postgres") === "postgres"
                    ? await readPackedPostgresMaterializationRows(tx, params.accountId, machineIds)
                    : await readInventoryStatement("installations", () => tx.pluginMachineMaterialization.findMany({
                        where: { accountId: params.accountId, machineId: { in: machineIds }, ...pluginFilter },
                        select: storedMaterializationRowSelect,
                        orderBy: [{ pluginId: "asc" }, { materializationId: "asc" }],
                    }), rows => rows.length);
            }
            const groupStarted = hasWebLatencyDriverStatements() ? performance.now() : undefined;
            const materializationsByMachine = new Map<string, StoredMaterializationRow[]>(currentMachines.map(({ id }) => [id, []]));
            for (const row of materializationRows) materializationsByMachine.get(row.machineId)!.push(row);
            const machines = currentMachines.map(({ id }) => ({ id, pluginMaterializations: materializationsByMachine.get(id)! }));
            const portableRows = materializationRows.filter(row => row.portableRelease);
            const coordinates = new Map(portableRows.map(row => [coordinate(row), {
                pluginId: row.pluginId, version: row.version,
            }]));
            if (groupStarted !== undefined) recordWebLatencyPhase(`db.${INVENTORY_TRANSACTION_CLASS}.group`,
                performance.now() - groupStarted, undefined, { rowCount: materializationRows.length });
            const releaseRows = coordinates.size === 0 ? [] : await readInventoryStatement("releases", () => tx.accountPluginRelease.findMany({
                where: { accountId: params.accountId, OR: [...coordinates.values()] },
                select: storedReleaseFactsSelect,
            }), releases => releases.length);
            return { availabilityCursor: account.seq, machines, releaseRows };
        }, { transactionClass: INVENTORY_TRANSACTION_CLASS }));
        const admissionStarted = process.env.HAPPIER_WEB_LATENCY_TRACE === '1' ? performance.now() : undefined;
        const unreadableMachines: Array<Readonly<{
            machineId: string;
            materializationCount: number;
            pluginIds: readonly string[];
        }>> = [];
        const snapshots = machines.flatMap((machine) => {
            // A retained complete snapshot can have been reported by a prior Home.
            const reportedServerIdentityId = machine.pluginMaterializations[0]?.serverIdentityId ?? serverIdentityId;
            const materializations: PluginMachineMaterializationV1[] = [];
            const unreadableRows: StoredMaterializationRow[] = [];
            for (const row of machine.pluginMaterializations) {
                const projected = projectStoredMaterialization(row);
                if (projected === null || row.serverIdentityId !== reportedServerIdentityId) unreadableRows.push(row);
                else materializations.push(projected);
            }
            if (unreadableRows.length > 0) {
                unreadableMachines.push({
                    machineId: machine.id,
                    materializationCount: unreadableRows.length,
                    pluginIds: [...new Set(unreadableRows.map((row) => row.pluginId))]
                        .sort(comparePluginIds),
                });
                // A partial machine body is not an exact removal observation.
                // Retain that machine's prior accepted body on clients instead.
                return [];
            }
            return [{
                serverIdentityId: reportedServerIdentityId,
                machineId: machine.id,
                materializations,
            }];
        });
        if (unreadableMachines.length > 0) {
            warn({
                module: "plugin-availability",
                unreadableMachines,
            }, "Unreadable refreshable plugin materializations were omitted from Account availability");
        }
        const portableMaterializationsByCoordinate = new Map<string, PluginMachineMaterializationV1[]>();
        let materializationCount = 0;
        for (const snapshot of snapshots) {
            materializationCount += snapshot.materializations.length;
            for (const row of snapshot.materializations) {
                if (!row.portableRelease) continue;
                const key = coordinate(row);
                const rows = portableMaterializationsByCoordinate.get(key);
                if (rows) rows.push(row);
                else portableMaterializationsByCoordinate.set(key, [row]);
            }
        }
        const releases = releaseRows.flatMap(row => {
            const candidates = portableMaterializationsByCoordinate.get(coordinate(row));
            if (!candidates) return [];
            const release = releaseFactsFromRow(row);
            return candidates.some(candidate => isExactPluginMachineMaterializationReleaseCorrespondenceV1(candidate, release))
                ? [release] : [];
        });
        if (admissionStarted !== undefined) recordWebLatencyPhase(`db.${INVENTORY_TRANSACTION_CLASS}.admit`,
            performance.now() - admissionStarted, undefined, { rowCount: materializationCount });
        return { availabilityCursor, snapshots, releases, inventoryComplete: unreadableMachines.length === 0 };
    }

    async function listIntentIds(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityIntentsListActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityIntentsListActionInputV1Schema, params.input);
        const { results, readPluginIds, ...page } = await readIntentBatch({
            accountId: params.accountId, selection: { kind: "list", input },
        });
        return {
            ...page,
            intentReads: results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []),
            failedPluginIds: results.flatMap((result, index) => result.status === "rejected" ? [readPluginIds[index]!] : []),
        };
    }

    async function readIntent(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityIntentReadActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityIntentReadActionInputV1Schema, params.input);
        const batch = await readIntentBatch({ accountId: params.accountId, selection: { kind: "read", input } });
        const result = batch.results[0]!;
        if (result.status === "rejected") throw result.reason;
        return result.value.response;
    }

    async function readIntentBatch(params: Readonly<{
        accountId: string;
        selection:
            | Readonly<{ kind: "list"; input: z.infer<typeof PluginAvailabilityIntentsListActionInputV1Schema> }>
            | Readonly<{ kind: "read"; input: z.infer<typeof PluginAvailabilityIntentReadActionInputV1Schema> }>;
    }>) {
        const input = params.selection.kind === "read" ? params.selection.input : undefined;
        const list = params.selection.kind === "list" ? params.selection.input : undefined;
        const omitDeclarations = input?.omitDeclarations === true || list?.omitDeclarations === true;
        // Declarations are content-addressed: reads project digests from the
        // body-free storage summary; only named digests read the stored bodies.
        const bodyDigests = input?.declarationDigests;
        const [capability, current] = await Promise.all([
            // A hosting failure still refuses each selected plugin without
            // preventing an empty list or hiding the Account-not-found error.
            Promise.allSettled([resolveHostingCapability()]),
            // The cursor fences the whole UI projection, so it and the selected
            // intent/release facts must come from one committed snapshot.
            inReadSnapshot(async (tx) => {
                if (input?.controller) {
                    try {
                        const homeId = await readCurrentServerIdentityId(process.env, tx);
                        if (!homeId || (input.homeId !== undefined && input.homeId !== homeId)) throw new Error('home_changed');
                        await requireManagedControllerInTx(tx, { homeId, custodianAccountId: params.accountId, controller: input.controller });
                    } catch {
                        throw new PluginAvailabilityOperationError('plugin_availability_invalid_request');
                    }
                }
                // An exact named read selects only its plugins: no census page.
                const named = list?.pluginIds;
                const capturedRows = await readIntentRows(tx, {
                    accountId: params.accountId,
                    ...(input ? { pluginId: input.pluginId } : {}),
                    ...(named ? { pluginIds: named } : {}),
                    ...(list?.cursor ? { after: list.cursor } : {}),
                    ...(list && !named ? { take: PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE + 1 } : {}),
                    list: true,
                    ...(omitDeclarations ? { omitDeclarations: true } : {}),
                });
                const account = capturedRows[0];
                if (!account) throw new PluginAvailabilityOperationError('plugin_account_not_found');
                const rows = capturedRows.filter((row): row is typeof row & { pluginId: string } => row.pluginId !== null);
                const candidates = [...new Set([
                    ...rows.map(row => row.pluginId),
                    ...(input ? [input.pluginId] : named
                        ?? (list?.knownPluginIds ?? []).filter(pluginId => !list?.cursor || pluginId > list.cursor)),
                ])].sort(comparePluginIds);
                const readPluginIds = list ? candidates.slice(0, PLUGIN_ACCOUNT_AVAILABILITY_INTENT_PAGE_SIZE) : candidates;
                const pageIds = new Set(readPluginIds);
                const intentRows = rows.filter(row => pageIds.has(row.pluginId));
                const coordinates = intentRows.flatMap(row => row.desiredVersion
                    ? [{ pluginId: row.pluginId, version: row.desiredVersion }] : []);
                const releases = coordinates.length > 0
                    ? await tx.accountPluginRelease.findMany({
                        where: { accountId: params.accountId, OR: coordinates },
                        select: {
                            id: true,
                            accountId: true,
                            pluginId: true,
                            version: true,
                            archiveDigestSha256: true,
                            normalizedManifest: true,
                            collectionContracts: true,
                            uiSlots: true,
                            packageAssetArchive: true,
                            packageAssetArtifactId: true,
                            packageAssetArtifact: { select: { id: true, accountId: true } },
                            uiArtifacts: {
                                select: {
                                    contributionId: true,
                                    tier: true,
                                    platform: true,
                                    artifactId: true,
                                    artifactDigest: true,
                                    compatibility: true,
                                    release: {
                                        select: {
                                            accountId: true,
                                            pluginId: true,
                                            version: true,
                                        },
                                    },
                                },
                                orderBy: [{ contributionId: "asc" }, { tier: "asc" }, { platform: "asc" }],
                            },
                        },
                    })
                    : [];
                const managedResources = input?.includeManagedResources === true
                    ? await readManagedResourceDependenciesInTx(tx, { kind: 'plugin', accountId: params.accountId, pluginId: input.pluginId,
                        ...(input.controller ? { controller: input.controller } : {}) })
                    : undefined;
                const exact = intentRows[0];
                const declarationBodies = input && bodyDigests
                    ? await readReleaseLessDeclarationBodiesTx(tx, params.accountId, exact ? {
                        enabled: exact.enabled === true || exact.enabled === 1,
                        desiredVersion: exact.desiredVersion,
                        releaseLessDeclaration: exact.releaseLessDeclarationSummaryText
                            ? JSON.parse(exact.releaseLessDeclarationSummaryText) as unknown : null,
                    } : null, input.pluginId, bodyDigests)
                    : undefined;
                return { availabilityCursor: account.availabilityCursor, intentRows, releases, readPluginIds, declarationBodies,
                    pluginIds: intentRows.map(row => row.pluginId),
                    ...(candidates.length > readPluginIds.length ? { nextCursor: readPluginIds.at(-1)! } : {}),
                    ...(managedResources !== undefined ? { managedResources,
                        managedResourcesReviewed: acceptsManagedResourceDispositions(managedResources, input?.managedResourceDispositions) } : {}) };
            }),
        ]);
        const intents = new Map(current.intentRows.map(row => [row.pluginId, decodeIntentReadRow(row)]));
        const listDeclarations: ReturnType<typeof readIntentListDeclarations> = omitDeclarations
            ? new Map() : readIntentListDeclarations(current.intentRows);
        const releases = new Map(current.releases.map(row => [row.pluginId, row]));
        const results = await Promise.allSettled(current.readPluginIds.map(async pluginId => {
            const hosting = capability[0]!;
            if (hosting.status === "rejected") throw hosting.reason;
            const intentRow = intents.get(pluginId);
            const release = releases.get(pluginId);
            const intent = intentRow ? intentFromRow(intentRow) : null;
            const listDeclaration = listDeclarations.get(pluginId);
            const machineDeclarations = omitDeclarations ? []
                : listDeclaration?.machineDeclarations ?? readCurrentMachinePluginDeclarationsV1(intentRow, pluginId).map(entry => ({
                    machineId: entry.machineId, machineInstallationId: entry.machineInstallationId,
                    declaration: { declarationDigestSha256: entry.declaration.declarationDigestSha256 } }));
            const currentDeclaration = omitDeclarations ? null
                : listDeclaration ? listDeclaration.currentDeclaration
                    : readCurrentPluginDeclarationV1({ pluginId, intent: intentRow, release });
            // Releases written before package assets have no immutable descriptor.
            // They are intentionally unavailable to the current release-facts ABI
            // rather than being populated with a guessed empty archive.
            const facts = release?.packageAssetArchive === null
                ? null
                : release
                    ? releaseFactsFromRow(release)
                    : null;
            const response: PluginAvailabilityIntentReadActionOutputV1 = {
                availabilityCursor: current.availabilityCursor,
                ...(current.managedResources !== undefined ? { managedResources: current.managedResources,
                    managedResourcesReviewed: current.managedResourcesReviewed } : {}),
                hostingCapability: hosting.value,
                intent,
                release: facts,
                ...(omitDeclarations ? {} : {
                    currentDeclaration: currentDeclaration
                        ? { declarationDigestSha256: currentDeclaration.declarationDigestSha256 } : null,
                }),
                ...(machineDeclarations.length > 0 ? { machineDeclarations } : {}),
                ...(current.declarationBodies ? { declarationBodies: current.declarationBodies } : {}),
                uiArtifacts: facts ? release!.uiArtifacts.map((row) => {
                    const slot = facts.uiSlots.find((candidate) => (
                        candidate.contributionId === row.contributionId
                        && candidate.tier === row.tier
                        && candidate.platform === row.platform
                    ));
                    if (!slot || !isStoredLinkForDeclaredSlot(row, slot)) {
                        throw new PluginAvailabilityOperationError("plugin_release_content_conflict");
                    }
                    return linkFromRow(row, slot);
                }) : [],
                packageAssets: facts && release
                    ? [packageAssetLinkFromRow(release, facts.packageAssetArchive)]
                        .filter((link): link is PluginAccountPluginPackageAssetLinkV1 => link !== null)
                    : [],
            };
            return { pluginId, response };
        }));
        return { availabilityCursor: current.availabilityCursor, pluginIds: current.pluginIds,
            readPluginIds: current.readPluginIds, ...(current.nextCursor ? { nextCursor: current.nextCursor } : {}), results };
    }

    async function setIntent(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityIntentSetActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityIntentSetActionInputV1Schema, params.input);
        const expectedRevision = parseExpectedIntentRevision(input.expectedRevision);
        const projectScope = input.projectScope ? normalizePluginProjectScopeV1(input.projectScope) : input.projectScope;

        try {
            const outcome = await inTx(async (tx) => {
                const collectionAudience = await readCollectionSharingAudienceInTx(tx, { accountId: params.accountId, pluginId: input.pluginId });
                await acquireAccountChangePublicationLocksInTx(tx, [params.accountId, ...collectionAudience], { includeSingleAccount: true, intent: "serializing" });
                const release = input.desiredVersion === null
                    ? null
                    : await resolveReleaseTx(tx, params.accountId, {
                        pluginId: input.pluginId,
                        version: input.desiredVersion,
                    });
                if (input.desiredVersion !== null && !release) {
                    throw new PluginAvailabilityOperationError(
                        "plugin_release_not_found",
                    );
                }
                const current = await tx.accountPluginIntent.findUnique({
                    where: {
                        accountId_pluginId: {
                            accountId: params.accountId,
                            pluginId: input.pluginId,
                        },
                    },
                    select: INTENT_ROW_SELECT,
                });
                // Reject stale callers before asking Data to inspect or
                // promote candidate work. The final revision-fenced update
                // remains the concurrent CAS authority below.
                if (
                    (current === null && expectedRevision !== null)
                    || (
                        current !== null
                        && (expectedRevision === null || current.revision !== expectedRevision)
                    )
                ) {
                    throw new PluginAvailabilityOperationError(
                        "plugin_intent_revision_conflict",
                    );
                }
                const currentIntent = current ? intentFromRow(current) : null;
                const expectedContracts = release
                    ? releaseFactsFromRow(release).collectionContracts
                    : currentIntent?.desiredVersion === null ? currentIntent.writableCollections : [];
                if (!collectionContractsEqual(expectedContracts, input.writableCollections)) {
                    throw new PluginAvailabilityOperationError("plugin_release_collection_contract_mismatch");
                }
                // An identical body is an idempotent rejoin: it is not a
                // semantic change, so it writes nothing, keeps the revision,
                // and does not advance Account.seq.
                if (currentIntent !== null) {
                    if (
                        currentIntent.desiredVersion === input.desiredVersion
                        && currentIntent.enabled === input.enabled
                        && (projectScope === undefined || JSON.stringify(currentIntent.projectScope ?? null) === JSON.stringify(projectScope))
                        && currentIntent.offlineUiHosting === input.offlineUiHosting
                        && collectionContractsEqual(currentIntent.writableCollections, input.writableCollections)
                    ) {
                        return { intent: currentIntent };
                    }
                }
                if (!input.enabled) {
                    const resources = await readManagedResourceDependenciesInTx(tx, { kind: "plugin", accountId: params.accountId, pluginId: input.pluginId });
                    if (!acceptsManagedResourceDispositions(resources, input.managedResourceDispositions)) throw new PluginAvailabilityOperationError("managed_resources_review_required", undefined, resources);
                }
                return await transitionIntentTx({
                    tx,
                    accountId: params.accountId,
                    pluginId: input.pluginId,
                    current,
                    next: {
                        desiredVersion: input.desiredVersion,
                        enabled: input.enabled,
                        projectScope,
                        offlineUiHosting: input.offlineUiHosting,
                        writableCollections: input.writableCollections,
                        releaseLessDeclaration: input.desiredVersion === null
                            ? readCurrentReleaseLessDeclarationV1(current, input.pluginId)
                            : null,
                    },
                });
            }, {
                // Exclusive Account admission precedes mutable intent, quota and
                // readiness reads. ReadCommitted observes their current state
                // after a lock wait instead of retaining PostgreSQL's earlier snapshot.
                isolationLevel: "ReadCommitted",
                transactionClass: "plugin-availability.intent-set",
            });
            return outcome;
        } catch (error) {
            throw intentTransitionError(error);
        }
    }

    /**
     * The release-less arm of the intent owner. A daemon-selected plugin
     * (bundled, trusted development, drop-in) has no portable release, so its
     * host claims the Account intent with its own admitted manifest. The server
     * digests that manifest at ingestion and stores the body by digest. Later
     * claims can resolve that digest in the Account without admitting the body
     * again. Each authenticated Machine/installation retains its own reference.
     * Collections retain their Account-scoped schema merge; declarations have
     * no competing version heuristic. An equal claim is an idempotent rejoin,
     * same-Machine development edits replace its entry, and a present-user
     * release selection is never overridden. Old unsigned claims remain
     * unattributed and cannot overwrite any Machine's declaration.
     */
    async function claimCollectionWriters(params: Readonly<{
        accountId: string;
        input: unknown;
        publisher?: VerifiedPluginInstallationPublisher;
        decodedJson?: true;
    }>): Promise<PluginAvailabilityCollectionWritersClaimActionOutputV1> {
        const readClaimManifestDigest = params.decodedJson ? params.publisher?.readClaimManifestDigest : undefined;
        if (!readClaimManifestDigest) {
            const input = parseOperationInput(PluginAvailabilityCollectionWritersClaimActionInputV1Schema, params.input);
            return claimAdmittedCollectionWriters({ ...params, input });
        }
        const input = await parseDecodedPluginAvailabilityCollectionWritersClaimV1(params.input, yieldToEventLoop);
        if (!input) throw new PluginAvailabilityOperationError("plugin_availability_invalid_request");
        let digest: PluginUiArtifactDigestV1 | undefined;
        if ("manifest" in input && params.input !== null && typeof params.input === "object" && "manifest" in params.input) {
            await yieldToEventLoop();
            digest = readClaimManifestDigest(params.input.manifest, input.manifest);
        }
        return claimAdmittedCollectionWriters({ ...params, input }, digest);
    }

    async function claimCollectionWritersBatch(params: Readonly<{
        accountId: string;
        input: unknown;
        publisher?: VerifiedPluginInstallationPublisher;
        decodedJson?: true;
    }>): Promise<PluginAvailabilityCollectionWritersClaimBatchOutputV1> {
        const digests = new Map<PluginAvailabilityCollectionWritersClaimActionInputV1, PluginUiArtifactDigestV1>();
        const readClaimManifestDigest = params.publisher?.readClaimManifestDigest;
        const batch = await parsePluginAvailabilityCollectionWritersClaimBatchV1(params.input, yieldToEventLoop,
            params.decodedJson ? {
                decodedJson: true,
                ...(readClaimManifestDigest ? {
                    onManifestAdmitted(wireManifest, claim) {
                        const digest = readClaimManifestDigest(wireManifest, claim.manifest);
                        if (digest) digests.set(claim, digest);
                    },
                } : {}),
            } : undefined);
        if (!batch) throw new PluginAvailabilityOperationError("plugin_availability_invalid_request");
        const complete = (results: ClaimBatchResult[]): PluginAvailabilityCollectionWritersClaimBatchOutputV1 => {
            if (results.length === batch.claims.length) return { results };
            const admitted = new Map(results.map(result => [result.pluginId, result]));
            return { results: batch.claims.map(({ pluginId, input }) => input
                ? admitted.get(pluginId)!
                : { pluginId, error: "plugin_availability_invalid_request" }) };
        };
        const carriesBodies = batch.claims.some(({ input }) => input !== null && "manifest" in input);
        if (carriesBodies) manifestClaimsInFlight += 1;
        try {
            // Complete identity preparation before SQLite takes the writer. Retry
            // and mixed-result recovery share these exact admitted inputs.
            const claims: AdmittedCollectionWriterClaim[] = [];
            for (const { input } of batch.claims) {
                if (!input) continue;
                await yieldToEventLoop();
                claims.push(admitCollectionWriterClaim(input, digests.get(input)));
            }
            const sqlite = getDbProviderFromEnv(process.env, "postgres") === "sqlite";
            let failedClaim: { claim: AdmittedCollectionWriterClaim; error: unknown } | undefined;
            if (sqlite && claims.length > 1) {
                try {
                    const results = await inTx(async tx => {
                        failedClaim = undefined;
                        const currentRows = new Map<string, StoredIntentRow>();
                        for (const chunk of portableQueryChunks({ values: claims, bindingsPerValue: 1, fixedBindings: 1 })) {
                            const rows = await readIntentRows(tx, {
                                accountId: params.accountId, pluginIds: chunk.map(claim => claim.pluginId),
                                list: true, includeDisabled: true,
                            });
                            for (const row of rows) {
                                if (row.pluginId) currentRows.set(row.pluginId, decodeClaimIntentRow(row));
                            }
                        }
                        const results: ClaimBatchResult[] = [];
                        const batch = createSqliteClaimBatch(tx, params.accountId, claims.map(claim => claim.pluginId));
                        for (const claim of claims) {
                            // Fast synchronous statements still starve I/O when
                            // only Prisma's promise continuations run between them.
                            await yieldToEventLoop();
                            try {
                                await claimCollectionWritersTx(tx, params, claim, {
                                    current: currentRows.get(claim.pluginId) ?? null,
                                    batch,
                                });
                                results.push({ pluginId: claim.pluginId });
                            } catch (error) {
                                failedClaim = { claim, error };
                                throw error;
                            }
                        }
                        await applyPluginDeclarationWritesTx(tx, params.accountId, batch.declarationWrites);
                        markSqlitePluginAvailabilityChanges(tx, params.accountId, batch.changedPluginIds.map(availabilityChangeHint));
                        // Let unrelated requests run between SQLite's synchronous
                        // declaration insert and the transaction's durable commit.
                        if (batch.declarationWrites.length > 0) await yieldToEventLoop();
                        return results;
                    }, { transactionClass: "plugin-availability.collection-writers-claim-batch" });
                    return complete(results);
                } catch (error) {
                    // Only a failure inside a claim is attributable. Let the
                    // transaction roll back before preserving independent results.
                    // A begin/flush/commit failure belongs to the whole attempt.
                    if (failedClaim?.error !== error) {
                        return complete(claims.map(claim => collectionWriterClaimFailure(claim.pluginId, error)));
                    }
                }
            }

            const settle = async (claim: AdmittedCollectionWriterClaim): Promise<ClaimBatchResult> => {
                try {
                    if (failedClaim?.claim === claim) throw failedClaim.error;
                    await runCollectionWritersClaim(params, claim, sqlite ? undefined : { fromBatch: true });
                    return { pluginId: claim.pluginId };
                } catch (error) {
                    return collectionWriterClaimFailure(claim.pluginId, error);
                }
            };
            if (!sqlite) return complete(await Promise.all(claims.map(settle)));
            const results: ClaimBatchResult[] = [];
            for (const claim of claims) {
                await yieldToEventLoop();
                results.push(await settle(claim));
            }
            return complete(results);
        } finally {
            if (carriesBodies && --manifestClaimsInFlight === 0) trimNativeHeap();
        }
    }

    type ClaimBatchResult = PluginAvailabilityCollectionWritersClaimBatchOutputV1["results"][number];
    type CollectionWriterClaimAccount = Readonly<{
        accountId: string;
        publisher?: VerifiedPluginInstallationPublisher;
    }>;

    type AdmittedCollectionWriterClaim = Readonly<{
        input: PluginAvailabilityCollectionWritersClaimActionInputV1;
        pluginId: string;
        ingested: ReleaseLessDeclarationV1 | null;
    }>;

    function admitCollectionWriterClaim(
        input: PluginAvailabilityCollectionWritersClaimActionInputV1,
        verifiedDigest?: PluginUiArtifactDigestV1,
    ): AdmittedCollectionWriterClaim {
        return "manifest" in input
            ? { input, pluginId: input.manifest.id, ingested: verifiedDigest
                ? { manifest: input.manifest, manifestDigestSha256: verifiedDigest }
                : createReleaseLessDeclarationV1(input.manifest) }
            : { input, pluginId: input.pluginId, ingested: null };
    }

    function collectionWriterClaimFailure(pluginId: string, error: unknown): ClaimBatchResult {
        const refusal = intentTransitionError(error);
        if (refusal instanceof PluginAvailabilityOperationError) {
            return { pluginId, error: refusal.code,
                ...(refusal.collectionId === undefined ? {} : { collectionId: refusal.collectionId }) };
        }
        warn({ module: "plugin-availability", pluginId }, "Account Collection writer publication failed");
        return { pluginId, error: "plugin_account_storage_unavailable", retryable: true };
    }

    function decodeClaimIntentRow(row: Awaited<ReturnType<typeof readIntentRows>>[number]): StoredIntentRow {
        return {
            ...decodeIntentReadRow(row),
            ...(row.releaseLessDeclarationSummaryText !== undefined ? {
                releaseLessDeclaration: row.releaseLessDeclarationSummaryText === null ? null
                    : JSON.parse(row.releaseLessDeclarationSummaryText) as unknown,
            } : {}),
        };
    }

    async function claimAdmittedCollectionWriters(params: CollectionWriterClaimAccount & Readonly<{
        input: PluginAvailabilityCollectionWritersClaimActionInputV1;
    }>, digest?: PluginUiArtifactDigestV1): Promise<PluginAvailabilityCollectionWritersClaimActionOutputV1> {
        const carriesBody = "manifest" in params.input;
        if (carriesBody) manifestClaimsInFlight += 1;
        try {
            return await runCollectionWritersClaim(params, admitCollectionWriterClaim(params.input, digest));
        } finally {
            if (carriesBody && --manifestClaimsInFlight === 0) trimNativeHeap();
        }
    }

    async function runCollectionWritersClaim(
        params: CollectionWriterClaimAccount,
        claim: AdmittedCollectionWriterClaim,
        options?: Readonly<{ fromBatch: true }>,
    ) {
        try {
            return await inTx(tx => claimCollectionWritersTx(tx, params, claim, options),
                { isolationLevel: "ReadCommitted", transactionClass: "plugin-availability.collection-writers-claim" });
        } catch (error) {
            throw intentTransitionError(error);
        }
    }

    async function claimCollectionWritersTx(
        tx: Tx,
        params: CollectionWriterClaimAccount,
        { input, pluginId, ingested }: AdmittedCollectionWriterClaim,
        batchContext?: Readonly<{ current: StoredIntentRow | null; batch: SqliteClaimBatch } | { fromBatch: true }>,
    ): Promise<PluginAvailabilityCollectionWritersClaimActionOutputV1> {
        const sqliteBatch = batchContext && "batch" in batchContext ? batchContext : undefined;
        const { prepare } = input;
        const carriesBody = "manifest" in input;
        // A grouped SQLite writer already holds the snapshot for all
        // distinct plugins. Otherwise read the exact body-free incumbent here.
        let current: StoredIntentRow | null;
        if (sqliteBatch) {
            current = sqliteBatch.current;
        } else {
            const [row] = await readIntentRows(tx, { accountId: params.accountId, pluginId, list: true, includeDisabled: true });
            current = row?.pluginId ? decodeClaimIntentRow(row) : null;
        }
        // A digest names only a previously admitted body in this Account.
        // Reuse the same declaration/Collection admission below; it is not
        // an authorization grant and never reads another Account's row.
        // Its identity and accountCollections are read without the body.
        const held = carriesBody ? null
            : findReleaseLessDeclarationByDigest(current?.releaseLessDeclaration, pluginId, input.manifestDigestSha256);
        const initialDeclaration = ingested ?? held?.declaration;
        if (!initialDeclaration) throw new PluginAvailabilityOperationError('plugin_declaration_not_found');
        let claimedDeclaration = initialDeclaration;
        const claimedDigest = claimedDeclaration.manifestDigestSha256;
        const readClaimedBody = async (stored: StoredIntentRow | null) => {
            if (ingested) return ingested;
            const body = findReleaseLessDeclarationByDigest(stored?.releaseLessDeclaration, pluginId, claimedDigest);
            if (!body) throw new PluginAvailabilityOperationError('plugin_declaration_not_found');
            // A changed digest-only claim reuses the held row. Only preparation consumes its full manifest.
            if (!prepare || !isSplitReleaseLessDeclaration(stored?.releaseLessDeclaration)) return body.declaration;
            const selected = await readSelectedDeclarationManifestsTx(tx, params.accountId, [{ key: 'claimed', pluginId,
                path: body.manifestPath, declarationDigestSha256: claimedDigest }]);
            const manifest = readStoredPluginManifestV2(selected.get('claimed'), pluginId);
            if (!manifest) throw new PluginAvailabilityOperationError('plugin_declaration_not_found');
            return { manifestDigestSha256: claimedDigest, manifest };
        };
        let accountCollections = claimedDeclaration.manifest.contributes.accountCollections;
        if (held) {
            const selected = await readSelectedDeclarationManifestsTx(tx, params.accountId, [{ key: 'claimed', pluginId,
                path: held.manifestPath, declarationDigestSha256: claimedDigest }], ['contributes', 'accountCollections']);
            if (!selected.has('claimed')) throw new PluginAvailabilityOperationError('plugin_declaration_not_found');
            // The server-normalized body of the validated producer (see readStoredPluginManifestV2).
            accountCollections = (selected.get('claimed') ?? undefined) as typeof accountCollections;
        }
        let materialized: readonly MaterializedPluginCollectionContract[];
        try {
            materialized = await materializePluginCollectionContractsTx({
                tx,
                pluginId,
                contributions: accountCollections,
            });
        } catch (error) {
            if (
                error instanceof PluginCollectionContractMaterializationError
                && error.code === "collection_contract_invalid"
            ) {
                throw new PluginAvailabilityOperationError(
                    "plugin_availability_invalid_request",
                );
            }
            throw error;
        }
        const claimed = materialized.map(({ ref }) => ref);
        const readCurrent = () => tx.accountPluginIntent.findUnique({
            where: { accountId_pluginId: { accountId: params.accountId, pluginId } },
            select: INTENT_ROW_SELECT,
        });
        const resolveClaim = async (current: StoredIntentRow | null) => {
            const currentIntent = current ? intentFromRow(current) : null;
            if (prepare && currentIntent === null) {
                throw new PluginAvailabilityOperationError("plugin_intent_writable_collections_not_ready");
            }
            if (currentIntent !== null && currentIntent.desiredVersion !== null) {
                throw new PluginAvailabilityOperationError("plugin_intent_release_selected");
            }
            const writers = new Map(
                (currentIntent?.writableCollections ?? []).map((ref) => [ref.collectionId, ref]),
            );
            const wideningChecks: Array<{
                target: MaterializedPluginCollectionContract;
                incumbent: (typeof claimed)[number];
            }> = [];
            for (const target of materialized) {
                const { ref } = target;
                const incumbent = writers.get(ref.collectionId);
                if (!incumbent || incumbent.schemaVersion < ref.schemaVersion) {
                    writers.set(ref.collectionId, ref);
                } else if (
                    incumbent.schemaVersion === ref.schemaVersion
                    && incumbent.contractDigest !== ref.contractDigest
                ) {
                    wideningChecks.push({ target, incumbent });
                }
            }
            if (wideningChecks.length > 0) {
                const collectionIds = wideningChecks.map(({ incumbent }) => incumbent.collectionId);
                const contractDigests = [...new Set(wideningChecks.map(({ incumbent }) => incumbent.contractDigest))];
                const contracts = await tx.pluginCollectionContract.findMany({
                    where: {
                        pluginId,
                        collectionId: { in: collectionIds },
                        contractDigest: { in: contractDigests },
                    },
                });
                const contractsByKey = new Map(
                    contracts.map((contract) => [`${contract.collectionId}\0${contract.contractDigest}`, contract]),
                );
                for (const { target, incumbent } of wideningChecks) {
                    const { ref } = target;
                    const source = contractsByKey.get(`${ref.collectionId}\0${incumbent.contractDigest}`);
                    if (!source || !isPluginCollectionSchemaWideningV1({
                        source: readMaterializedPluginCollectionContract(source),
                        target: target.contract,
                    })) {
                        // A compatible schema change needs no version ceremony.
                        // A narrowing never replaces the current writer or declaration.
                        throw new PluginAvailabilityOperationError("plugin_collection_contract_conflict", { collectionId: ref.collectionId });
                    }
                    writers.set(ref.collectionId, ref);
                }
            }
            const writableCollections = [...writers.values()];
            const merged = mergeReleaseLessDeclarationV2({ stored: current?.releaseLessDeclaration,
                declaration: claimedDeclaration, ...(params.publisher ? { publisher: params.publisher } : {}) });
            return {
                currentIntent,
                writableCollections,
                releaseLessDeclaration: claimedDeclaration,
                storedReleaseLessDeclaration: merged.stored,
                unchanged: currentIntent !== null
                    && collectionContractsEqual(currentIntent.writableCollections, writableCollections)
                    && merged.unchanged,
            };
        };
        let resolved = await resolveClaim(current);
        // Identical declaration and writer rejoins linearize at this read.
        // They perform no quota, promotion or Account mutation. Changed
        // claims capture the complete store before admission below.
        if (resolved.unchanged && resolved.currentIntent) {
            return { intent: resolved.currentIntent, ...(prepare ? { preparation: [] } : {}) };
        }
        // A cold batch claim has no declaration body to reload. Independent
        // batch transactions still check for a first writer under the Account fence.
        if ((!prepare || held) && (!batchContext || current !== null)) {
            current = await readCurrent();
            claimedDeclaration = await readClaimedBody(current);
            resolved = await resolveClaim(current);
            if (!prepare && resolved.unchanged && resolved.currentIntent) return { intent: resolved.currentIntent };
        }
        const { manifest } = claimedDeclaration;
        const declarationChange = prepare ? undefined : planPluginDeclarationChange(
            current?.releaseLessDeclaration, resolved.storedReleaseLessDeclaration, claimedDeclaration);
        // Immutable contracts are global, not Account state. Prepare
        // them before occupying this Account's publication fence, in
        // the same Contract→Account order as release publication.
        // Preparation only reads the incumbent. Actual intent/quota
        // promotion retains self-serializing admission; failed admission
        // still rolls materialization back atomically.
        const collectionAudience = prepare ? []
            : sqliteBatch ? await sqliteBatch.batch.readAudience(pluginId)
                : await readCollectionSharingAudienceInTx(tx, { accountId: params.accountId, pluginId });
        const audience = [params.accountId, ...collectionAudience];
        const unfenced = sqliteBatch ? audience.filter(id => !sqliteBatch.batch.fencedAccountIds.has(id)) : audience;
        if (unfenced.length > 0) {
            await acquireAccountChangePublicationLocksInTx(tx, unfenced, {
                includeSingleAccount: true, intent: prepare ? "content" : "serializing",
            });
            for (const id of unfenced) sqliteBatch?.batch.fencedAccountIds.add(id);
        }
        if (!sqliteBatch) {
            // Preserve the admission/CAS contract without fetching or
            // decoding manifests while holding the Account lock. A changed
            // incumbent replays through the existing transaction owner.
            const admitted = await tx.accountPluginIntent.findUnique({
                where: { accountId_pluginId: { accountId: params.accountId, pluginId } },
                select: { revision: true },
            });
            if (admitted?.revision !== current?.revision) {
                throw new TransactionReplayRequiredError("plugin-intent-changed");
            }
        }
        const { currentIntent, writableCollections, releaseLessDeclaration } = resolved;
        if (prepare && currentIntent) {
            // Preparation reads the incumbent and materializes the target,
            // but never publishes a declaration or writer before promotion.
            const preparation: NonNullable<PluginAvailabilityCollectionWritersClaimActionOutputV1['preparation']> = [];
            const currentWritableById = new Map(
                currentIntent.writableCollections.map((ref) => [ref.collectionId, ref]),
            );
            const pendingPreparations: Array<{
                source: (typeof currentIntent.writableCollections)[number];
                target: (typeof claimed)[number];
            }> = [];
            for (const target of claimed) {
                const source = currentWritableById.get(target.collectionId);
                if (!source || source.schemaVersion >= target.schemaVersion) continue;
                if (releaseLessDeclaration.manifestDigestSha256 !== claimedDeclaration.manifestDigestSha256) {
                    throw new PluginAvailabilityOperationError("plugin_collection_contract_conflict", { collectionId: target.collectionId });
                }
                pendingPreparations.push({ source, target });
            }
            if (pendingPreparations.length > 0) {
                const storedContracts = await tx.pluginCollectionContract.findMany({
                    where: {
                        pluginId,
                        collectionId: { in: [...new Set(pendingPreparations.map((item) => item.source.collectionId))] },
                        contractDigest: { in: [...new Set(pendingPreparations.map((item) => item.source.contractDigest))] },
                    },
                });
                const storedByKey = new Map(
                    storedContracts.map((contract) => [
                        `${contract.collectionId}\0${contract.schemaVersion}\0${contract.contractDigest}`,
                        contract,
                    ]),
                );
                for (const { source, target } of pendingPreparations) {
                    const stored = storedByKey.get(`${source.collectionId}\0${source.schemaVersion}\0${source.contractDigest}`);
                    if (!stored) throw new PluginAvailabilityOperationError("plugin_intent_writable_collections_not_ready");
                    preparation.push({
                        source: readMaterializedPluginCollectionDeclaration(stored),
                        binding: {
                            source,
                            target,
                            candidate: {
                                releaseVersion: manifest.version,
                                artifactDigest: releaseLessDeclaration.manifestDigestSha256,
                                releaseLessManifest: manifest,
                            },
                        },
                    });
                }
            }
            return { intent: currentIntent, preparation };
        }
        if (resolved.unchanged && currentIntent) {
            return { intent: currentIntent };
        }
        return await transitionIntentTx({
            tx,
            accountId: params.accountId,
            pluginId,
            current,
            ...(sqliteBatch ? { sqliteBatch: sqliteBatch.batch } : {}),
            materialized,
            next: {
                desiredVersion: null,
                enabled: currentIntent?.enabled ?? true,
                offlineUiHosting: currentIntent?.offlineUiHosting ?? "disabled",
                writableCollections,
                releaseLessDeclaration,
                declarationChange,
            },
        });
    }

    async function publishUiArtifact(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityUiArtifactPublishActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityUiArtifactPublishActionInputV1Schema, params.input);
        const capability = await resolveHostingCapability();
        if (!capability.enabled) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_hosting_unsupported",
            );
        }
        const artifact = decodeArtifactEnvelope(input.artifact);
        if (!isExactPlainUiArtifactArchive({
            pluginId: input.release.pluginId,
            slot: input.slot,
            envelope: artifact,
        })) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_invalid_content",
            );
        }

        const publish = async (tx: Tx, rejoinOnly = false): Promise<PluginAvailabilityUiArtifactPublishActionOutputV1> => {
            const release = await resolveReleaseTx(tx, params.accountId, input.release);
            if (!release) {
                throw new PluginAvailabilityOperationError("plugin_release_not_found");
            }
            const facts = releaseFactsFromRow(release);
            const declaredSlot = facts.uiSlots.find((slot) => (
                slot.contributionId === input.slot.contributionId
                && slot.artifactId === input.slot.artifactId
                && slot.tier === input.slot.tier
                && slot.platform === input.slot.platform
            ));
            if (!declaredSlot || !slotsEqual(declaredSlot, input.slot)) {
                throw new PluginAvailabilityOperationError(
                    "plugin_release_content_conflict",
                );
            }
            await assertHostingIntentTx({
                tx,
                accountId: params.accountId,
                pluginId: release.pluginId,
                version: release.version,
                kind: "ui",
            });

            const existingLink = await resolveStoredSlotLinkTx(tx, release.id, input.slot);
            if (existingLink) {
                if (!isStoredLinkForDeclaredSlot(existingLink, declaredSlot)) {
                    throw new PluginAvailabilityOperationError(
                        "plugin_release_content_conflict",
                    );
                }
                if (
                    !await isStoredHostedArtifactRejoin({
                        tx,
                        accountId: params.accountId,
                        artifactId: input.accountArtifactId,
                        link: existingLink,
                        envelope: artifact,
                    })
                ) {
                    throw new PluginAvailabilityOperationError(
                        "plugin_ui_artifact_conflict",
                    );
                }
                return { outcome: "rejoined", link: linkFromRow(existingLink, declaredSlot) };
            }

            if (rejoinOnly) {
                throw new PluginAvailabilityOperationError("plugin_ui_artifact_conflict");
            }

            const existingArtifact = await tx.artifact.findUnique({
                where: { id: input.accountArtifactId },
                select: { id: true },
            });
            if (existingArtifact) {
                throw new PluginAvailabilityOperationError(
                    "plugin_ui_artifact_conflict",
                );
            }
            await assertHostingCapacityTx({
                tx,
                accountId: params.accountId,
                capability,
                candidateBytes: artifactEnvelopeByteLength(artifact),
                kind: "ui",
            });
            const created = await createArtifactTx(tx, {
                actorUserId: params.accountId,
                artifactId: input.accountArtifactId,
                kind: deriveArtifactCoarseKindV1({ kind: PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1 }),
                header: artifact.header,
                body: artifact.body,
                dataEncryptionKey: artifact.dataEncryptionKey,
                markChanged: async (artifactId) => {
                    await tx.accountPluginUiArtifact.create({
                        data: {
                            releaseId: release.id,
                            ...slotCoordinates(declaredSlot),
                            artifactId,
                            artifactDigest: declaredSlot.artifactDigest,
                            compatibility: toPrismaJson({ hostUiApiRange: declaredSlot.hostUiApiRange }),
                        },
                    });
                    return await markAvailabilityChangedTx(
                        tx,
                        params.accountId,
                        release.pluginId,
                    );
                },
            });
            if (!created.ok) {
                if (created.error === "invalid-params") {
                    throw new PluginAvailabilityOperationError(
                        "plugin_ui_artifact_invalid_content",
                    );
                }
                throw new PluginAvailabilityOperationError(
                    "plugin_ui_artifact_conflict",
                );
            }
            if (!created.didWrite) {
                throw new PluginAvailabilityOperationError(
                    "plugin_ui_artifact_conflict",
                );
            }
            const createdLink = await resolveStoredSlotLinkTx(tx, release.id, declaredSlot);
            if (!createdLink || !isStoredLinkForDeclaredSlot(createdLink, declaredSlot)) {
                throw new PluginAvailabilityOperationError(
                    "plugin_ui_artifact_conflict",
                );
            }
            return { outcome: "created", link: linkFromRow(createdLink, declaredSlot) };
        };

        try {
            return await inTx(publish, { /* UI/package publishers share aggregate hosting and Artifact storage budgets. */ isolationLevel: "Serializable" });
        } catch (error) {
            if (!isPrismaErrorCode(error, "P2002")) throw error;
            // A uniqueness race rejoins through the same transaction-local
            // release, intent, classification and Account-mode checks.
            return await inTx((tx) => publish(tx, true), { /* UI/package publishers share aggregate hosting and Artifact storage budgets. */ isolationLevel: "Serializable" });
        }
    }

    async function openQualifiedUiArtifact(params: Readonly<{
        accountId: string;
        input: PluginAvailabilityUiArtifactReadActionInputV1;
        browserExpectedDigest?: PluginUiArtifactDigestV1;
    }>) {
        const input = params.input;
        const readAccountMode = () => db.account.findUnique({
            where: { id: params.accountId },
            select: { encryptionMode: true },
        });
        const browserAccount = params.browserExpectedDigest === undefined ? undefined : await readAccountMode();
        if (browserAccount === null) {
            throw new PluginAvailabilityOperationError("plugin_account_not_found");
        }
        if (browserAccount && browserAccount.encryptionMode !== "plain") {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_browser_e2ee_unavailable");
        }
        const capability = await resolveHostingCapability();
        if (!capability.enabled) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_hosting_unsupported",
            );
        }
        const [release, account] = await Promise.all([
            resolveReleaseTx(db, params.accountId, input.release),
            browserAccount ?? readAccountMode(),
        ]);
        if (!release) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
        }
        const accountMode = account
            ? resolveEffectiveAccountEncryptionModeFromAccountRow(account)
            : null;
        if (accountMode?.status !== "ready") {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_invalid_content");
        }
        if (!("purpose" in input)) {
            await inReadSnapshot(tx => assertHostingIntentTx({
                tx,
                accountId: params.accountId,
                pluginId: release.pluginId,
                version: release.version,
                kind: "ui",
            }), { singleStatementRead: true });
        }
        const link = await resolveStoredSlotLinkTx(db, release.id, input);
        if (!link || link.artifact.accountId !== params.accountId) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
        }
        const declaredSlot = releaseFactsFromRow(release).uiSlots.find((slot) => (
            slot.contributionId === input.contributionId
            && slot.artifactId === input.artifactId
            && slot.tier === input.tier
            && slot.platform === input.platform
        ));
        if (!declaredSlot || !isStoredLinkForDeclaredSlot(link, declaredSlot)) {
            throw new PluginAvailabilityOperationError(
                "plugin_release_content_conflict",
            );
        }
        if (
            "purpose" in input
            && input.expectedArtifactDigest !== link.artifactDigest
        ) {
            throw new PluginAvailabilityOperationError(
                "plugin_release_content_conflict",
            );
        }
        const opened = openArtifactStoredContentPair({
            accountId: params.accountId,
            artifactId: link.artifact.id,
            mode: accountMode.mode,
            dataEncryptionKey: link.artifact.dataEncryptionKey,
            header: link.artifact.header,
            body: link.artifact.body,
        });
        if (!opened) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_invalid_content",
            );
        }
        if (params.browserExpectedDigest !== undefined && params.browserExpectedDigest !== link.artifactDigest) {
            throw new PluginAvailabilityOperationError("plugin_release_content_conflict");
        }
        return { link: linkFromRow(link, declaredSlot), row: link.artifact, opened };
    }

    async function readUiArtifact(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityUiArtifactReadActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityUiArtifactReadActionInputV1Schema, params.input);
        const { link, row, opened } = await openQualifiedUiArtifact({ accountId: params.accountId, input });
        const artifact: PluginAvailabilityArtifactReadEnvelopeV1 = {
            header: privacyKit.encodeBase64(opened.header),
            headerVersion: row.headerVersion,
            body: privacyKit.encodeBase64(opened.body),
            bodyVersion: row.bodyVersion,
            dataEncryptionKey: privacyKit.encodeBase64(row.dataEncryptionKey),
            seq: row.seq,
        };
        return { link, artifact };
    }

    /**
     * Binds the release-authorized package archive to exactly one protected
     * Account Artifact. A fresh publisher rejoins the existing immutable link;
     * same-ID retries remain byte-exact and never replace accepted content.
     */
    async function publishPackageAsset(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityPackageAssetPublishActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityPackageAssetPublishActionInputV1Schema, params.input);
        const capability = await resolveHostingCapability();
        if (!capability.enabled) {
            throw new PluginAvailabilityOperationError(
                hostedArtifactPolicyError("packageAsset", "unsupported"),
            );
        }

        const publish = async (tx: Tx): Promise<PluginAvailabilityPackageAssetPublishActionOutputV1> => {
            const release = await resolveReleaseTx(tx, params.accountId, input.release);
            if (!release) {
                throw new PluginAvailabilityOperationError("plugin_package_asset_not_found");
            }
            const facts = packageAssetFactsFromRow(release);
            await assertHostingIntentTx({
                tx,
                accountId: params.accountId,
                pluginId: release.pluginId,
                version: release.version,
                kind: "packageAsset",
            });
            const existing = await resolveStoredPackageAssetLinkTx(tx, release.id);
            if (!existing) {
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_conflict",
                );
            }
            const envelope = decodeArtifactEnvelope(
                input.artifact,
                "plugin_package_asset_invalid_content",
            );
            if (
                existing.packageAssetArtifactId !== null
                || existing.packageAssetArtifact !== null
            ) {
                const link = packageAssetLinkFromRow(
                    existing,
                    facts.packageAssetArchive,
                );
                if (
                    !link
                    || !await isStoredHostedArtifactRejoin({
                        tx,
                        accountId: params.accountId,
                        artifactId: input.artifactId,
                        link: { artifactId: link.artifactId, artifact: existing.packageAssetArtifact! },
                        envelope,
                    })
                ) {
                    throw new PluginAvailabilityOperationError(
                        "plugin_package_asset_conflict",
                    );
                }
                if (!isExactPlainPackageAssetArchive({
                    descriptor: facts.packageAssetArchive,
                    envelope,
                })) {
                    throw new PluginAvailabilityOperationError(
                        "plugin_package_asset_invalid_content",
                    );
                }
                return { outcome: "rejoined", link };
            }

            if (!isExactPlainPackageAssetArchive({
                descriptor: facts.packageAssetArchive,
                envelope,
            })) {
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_invalid_content",
                );
            }
            const existingArtifact = await tx.artifact.findUnique({
                where: { id: input.artifactId },
                select: { id: true },
            });
            if (existingArtifact) {
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_conflict",
                );
            }
            await assertHostingCapacityTx({
                tx,
                accountId: params.accountId,
                capability,
                candidateBytes: artifactEnvelopeByteLength(envelope),
                kind: "packageAsset",
            });
            const created = await createArtifactTx(tx, {
                actorUserId: params.accountId,
                artifactId: input.artifactId,
                kind: deriveArtifactCoarseKindV1({ kind: PLUGIN_PACKAGE_ASSET_ARCHIVE_KIND_V1 }),
                header: envelope.header,
                body: envelope.body,
                dataEncryptionKey: envelope.dataEncryptionKey,
                markChanged: async (artifactId) => {
                    const linked = await tx.accountPluginRelease.updateMany({
                        where: {
                            id: release.id,
                            accountId: params.accountId,
                            packageAssetArtifactId: null,
                        },
                        data: { packageAssetArtifactId: artifactId },
                    });
                    if (linked.count !== 1) {
                        throw new PluginAvailabilityOperationError(
                            "plugin_package_asset_conflict",
                        );
                    }
                    return await markAvailabilityChangedTx(
                        tx,
                        params.accountId,
                        release.pluginId,
                    );
                },
            });
            if (!created.ok) {
                if (created.error === "invalid-params") {
                    throw new PluginAvailabilityOperationError(
                        "plugin_package_asset_invalid_content",
                    );
                }
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_conflict",
                );
            }
            if (!created.didWrite) {
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_conflict",
                );
            }
            const linked = await resolveStoredPackageAssetLinkTx(tx, release.id);
            const link = linked
                ? packageAssetLinkFromRow(linked, facts.packageAssetArchive)
                : null;
            if (!link || link.artifactId !== input.artifactId) {
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_conflict",
                );
            }
            return { outcome: "created", link };
        };

        try {
            return await inTx(publish, { /* UI/package publishers share aggregate hosting and Artifact storage budgets. */ isolationLevel: "Serializable" });
        } catch (error) {
            if (!isPrismaErrorCode(error, "P2002")) throw error;
            // Re-enter the same transaction owner: a uniqueness race grants
            // no exemption from current hosting, Account mode or ID checks.
            return await inTx(publish, { /* UI/package publishers share aggregate hosting and Artifact storage budgets. */ isolationLevel: "Serializable" });
        }
    }

    /**
     * Reopens a package Asset only after selected-release/hosting currentness
     * and its release-owned descriptor agree in one Availability transaction.
     */
    async function readPackageAsset(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityPackageAssetReadActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityPackageAssetReadActionInputV1Schema, params.input);
        const capability = await resolveHostingCapability();
        if (!capability.enabled) {
            throw new PluginAvailabilityOperationError(
                hostedArtifactPolicyError("packageAsset", "unsupported"),
            );
        }
        return await inReadSnapshot(async (tx) => {
            const account = await tx.account.findUnique({
                where: { id: params.accountId },
                select: { encryptionMode: true },
            });
            const accountMode = account
                ? resolveEffectiveAccountEncryptionModeFromAccountRow(account)
                : null;
            if (accountMode?.status !== "ready") {
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_invalid_content",
                );
            }
            const release = await resolveReleaseTx(tx, params.accountId, input.release);
            if (!release) {
                throw new PluginAvailabilityOperationError("plugin_package_asset_not_found");
            }
            const facts = packageAssetFactsFromRow(release);
            await assertHostingIntentTx({
                tx,
                accountId: params.accountId,
                pluginId: release.pluginId,
                version: release.version,
                kind: "packageAsset",
            });
            const stored = await resolveStoredPackageAssetLinkTx(tx, release.id);
            if (!stored) {
                throw new PluginAvailabilityOperationError("plugin_package_asset_not_found");
            }
            const link = packageAssetLinkFromRow(stored, facts.packageAssetArchive);
            if (!link) {
                if (
                    stored.packageAssetArtifactId === null
                    && stored.packageAssetArtifact === null
                ) {
                    throw new PluginAvailabilityOperationError("plugin_package_asset_not_found");
                }
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_conflict",
                );
            }
            const artifact = stored.packageAssetArtifact!;
            const opened = openArtifactStoredContentPair({
                accountId: params.accountId,
                artifactId: artifact.id,
                mode: accountMode.mode,
                dataEncryptionKey: artifact.dataEncryptionKey,
                header: artifact.header,
                body: artifact.body,
            });
            if (!opened) {
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_invalid_content",
                );
            }
            const envelope = {
                header: opened.header,
                body: opened.body,
                dataEncryptionKey: artifact.dataEncryptionKey,
            };
            if (!isExactPlainPackageAssetArchive({
                descriptor: facts.packageAssetArchive,
                envelope,
            })) {
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_invalid_content",
                );
            }
            return {
                link,
                artifact: {
                    header: privacyKit.encodeBase64(opened.header),
                    headerVersion: artifact.headerVersion,
                    body: privacyKit.encodeBase64(opened.body),
                    bodyVersion: artifact.bodyVersion,
                    dataEncryptionKey: privacyKit.encodeBase64(
                        copyArtifactBytes(artifact.dataEncryptionKey),
                    ),
                    seq: artifact.seq,
                },
            };
        });
    }

    /**
     * Reopens one current plain generated Artifact through the qualified
     * Availability reader. Issuance and every anonymous byte request share
     * this owner so withdrawal, selected-release, link, and archive checks
     * cannot drift into a one-time issuance decision.
     */
    async function openCurrentPlainBrowserArtifactFrame(params: Readonly<{
        accountId: string;
        input: PluginAvailabilityUiArtifactBrowserFrameIssueActionInputV1;
    }>): Promise<CurrentPlainBrowserArtifactFrame> {
        const input = params.input;
        const { sql, identifier } = storageSql();
        const coords = slotCoordinates(input);
        // Single-statement metadata-only snapshot check preserves instant revocation
        // (Account mode, release, hosting intent, slot link & digest) without reading BLOBs.
        const [row] = await inReadSnapshot(async (tx) => (
            await tx.$queryRaw<Array<BrowserArtifactFrameMetadataRawRow>>(sql.sql`
                SELECT
                    account_row.${identifier("encryptionMode")} AS account_encryption_mode,
                    release_row.id AS release_id,
                    release_row.${identifier("accountId")} AS release_account_id,
                    release_row.${identifier("pluginId")} AS release_plugin_id,
                    release_row.version AS release_version,
                    release_row.${identifier("archiveDigestSha256")} AS release_archive_digest_sha256,
                    release_row.${identifier("normalizedManifest")} AS release_normalized_manifest,
                    release_row.${identifier("collectionContracts")} AS release_collection_contracts,
                    release_row.${identifier("uiSlots")} AS release_ui_slots,
                    release_row.${identifier("packageAssetArchive")} AS release_package_asset_archive,
                    intent_row.${identifier("desiredVersion")} AS intent_desired_version,
                    intent_row.enabled AS intent_enabled,
                    intent_row.${identifier("offlineUiHosting")} AS intent_offline_ui_hosting,
                    link_row.${identifier("contributionId")} AS link_contribution_id,
                    link_row.tier AS link_tier,
                    link_row.platform AS link_platform,
                    link_row.${identifier("artifactId")} AS link_artifact_id,
                    link_row.${identifier("artifactDigest")} AS link_artifact_digest,
                    link_row.compatibility AS link_compatibility,
                    artifact_row.${identifier("accountId")} AS artifact_account_id
                FROM ${identifier("Account")} AS account_row
                LEFT JOIN ${identifier("AccountPluginRelease")} AS release_row
                    ON release_row.${identifier("accountId")} = account_row.id
                   AND release_row.${identifier("pluginId")} = ${input.release.pluginId}
                   AND release_row.version = ${input.release.version}
                LEFT JOIN ${identifier("AccountPluginIntent")} AS intent_row
                    ON intent_row.${identifier("accountId")} = account_row.id
                   AND intent_row.${identifier("pluginId")} = ${input.release.pluginId}
                LEFT JOIN ${identifier("AccountPluginUiArtifact")} AS link_row
                    ON link_row.${identifier("releaseId")} = release_row.id
                   AND link_row.${identifier("contributionId")} = ${coords.contributionId}
                   AND link_row.tier = ${coords.tier}
                   AND link_row.platform = ${coords.platform}
                LEFT JOIN ${identifier("Artifact")} AS artifact_row
                    ON artifact_row.id = link_row.${identifier("artifactId")}
                WHERE account_row.id = ${params.accountId}
            `)
        ), { singleStatementRead: true });
        if (!row) {
            throw new PluginAvailabilityOperationError("plugin_account_not_found");
        }
        if (row.account_encryption_mode !== "plain") {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_browser_e2ee_unavailable");
        }
        const capability = await resolveHostingCapability();
        if (!capability.enabled) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_hosting_unsupported");
        }
        if (
            row.release_id === null
            || row.release_account_id === null
            || row.release_plugin_id === null
            || row.release_version === null
            || row.release_archive_digest_sha256 === null
        ) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
        }
        const accountMode = resolveEffectiveAccountEncryptionModeFromAccountRow({
            encryptionMode: row.account_encryption_mode,
        });
        if (accountMode.status !== "ready") {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_invalid_content");
        }
        if (
            row.intent_desired_version !== row.release_version
            || !row.intent_enabled
            || row.intent_offline_ui_hosting !== "enabled"
        ) {
            throw new PluginAvailabilityOperationError(hostedArtifactPolicyError("ui", "notOptedIn"));
        }
        if (
            row.link_contribution_id === null
            || row.link_tier === null
            || row.link_platform === null
            || row.link_artifact_id === null
            || row.link_artifact_digest === null
            || row.artifact_account_id !== params.accountId
        ) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
        }
        const releaseRow: StoredReleaseRow = {
            id: row.release_id,
            accountId: row.release_account_id,
            pluginId: row.release_plugin_id,
            version: row.release_version,
            archiveDigestSha256: row.release_archive_digest_sha256,
            normalizedManifest: parseRawJsonIfString(row.release_normalized_manifest),
            collectionContracts: parseRawJsonIfString(row.release_collection_contracts),
            uiSlots: parseRawJsonIfString(row.release_ui_slots),
            packageAssetArchive: row.release_package_asset_archive === null
                ? null
                : parseRawJsonIfString(row.release_package_asset_archive),
        };
        const linkRow: StoredUiArtifactLinkRow = {
            contributionId: row.link_contribution_id,
            tier: row.link_tier,
            platform: row.link_platform,
            artifactId: row.link_artifact_id,
            artifactDigest: row.link_artifact_digest,
            compatibility: parseRawJsonIfString(row.link_compatibility),
            release: {
                accountId: row.release_account_id,
                pluginId: row.release_plugin_id,
                version: row.release_version,
            },
        };
        const declaredSlot = releaseFactsFromRow(releaseRow).uiSlots.find((slot) => (
            slot.contributionId === input.contributionId
            && slot.artifactId === input.artifactId
            && slot.tier === input.tier
            && slot.platform === input.platform
        ));
        if (!declaredSlot || !isStoredLinkForDeclaredSlot(linkRow, declaredSlot)) {
            throw new PluginAvailabilityOperationError("plugin_release_content_conflict");
        }
        if (input.expectedArtifactDigest !== linkRow.artifactDigest) {
            throw new PluginAvailabilityOperationError("plugin_release_content_conflict");
        }
        const link = linkFromRow(linkRow, declaredSlot);
        const cacheKey = `${link.accountArtifactId}:${link.artifactDigest}`;
        const cached = browserArtifactFrameCache.get(cacheKey);
        if (
            cached
            && cached.pluginId === input.release.pluginId
            && cached.archive.artifactGraph.artifactId === input.artifactId
            && cached.archive.artifactGraph.tier === input.tier
            && cached.archive.artifactGraph.hostUiApiRange === link.hostUiApiRange
            && cached.hostedWebPolicy.digest === input.expectedArtifactDigest
        ) {
            return {
                link,
                archive: cached.archive,
                hostedWebPolicy: cached.hostedWebPolicy,
            };
        }

        const artifactRow = await db.artifact.findUnique({
            where: { id: link.accountArtifactId },
            select: {
                id: true,
                accountId: true,
                header: true,
                body: true,
                dataEncryptionKey: true,
            },
        });
        if (!artifactRow || artifactRow.accountId !== params.accountId) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
        }
        const opened = openArtifactStoredContentPair({
            accountId: params.accountId,
            artifactId: artifactRow.id,
            mode: accountMode.mode,
            dataEncryptionKey: artifactRow.dataEncryptionKey,
            header: artifactRow.header,
            body: artifactRow.body,
        });
        if (!opened) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_invalid_content");
        }
        const archiveHeader = decodePlainArtifactStoredContent(opened.header);
        const archiveBodyEnvelope = decodePlainArtifactStoredContent(opened.body);
        const archiveBodyEncoded = readArtifactArchiveBodyString(archiveBodyEnvelope);
        const archiveBody = archiveBodyEncoded
            ? decodePluginUiArtifactArchiveBodyV1(archiveBodyEncoded)
            : null;
        if (archiveHeader === null || !archiveBody) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_invalid_content",
            );
        }
        const archive = openPluginUiArtifactArchiveV1({
            pluginId: input.release.pluginId,
            expectedArtifactDigest: input.expectedArtifactDigest,
            header: archiveHeader,
            body: archiveBody,
        });
        if (
            !archive
            || archive.artifactGraph.artifactId !== input.artifactId
            || archive.artifactGraph.tier !== input.tier
            || archive.artifactGraph.hostUiApiRange !== link.hostUiApiRange
        ) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_invalid_content",
            );
        }
        const hostedWebPolicy = deriveGeneratedHostedWebAssetPolicyV1(
            archive.artifactGraph,
        );
        if (
            !hostedWebPolicy
            || hostedWebPolicy.digest !== input.expectedArtifactDigest
        ) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_invalid_content",
            );
        }

        let byteLength = 0;
        for (const bytes of archive.files.values()) {
            byteLength += bytes.byteLength;
        }
        browserArtifactFrameCache.set(cacheKey, {
            pluginId: input.release.pluginId,
            archive,
            hostedWebPolicy,
            byteLength,
        });

        return {
            link,
            archive,
            hostedWebPolicy,
        };
    }

    /**
     * Issues the one browser-only stateless source capability after reusing the
     * qualified Artifact read owner. It never accepts renderer policy, URL,
     * bytes, cache, or bridge authority: the persisted graph and deployment
     * configuration are the only inputs to the sealed exact scope.
     */
    async function issueBrowserArtifactFrame(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityUiArtifactBrowserFrameIssueActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityUiArtifactBrowserFrameIssueActionInputV1Schema, params.input);
        const current = await openCurrentPlainBrowserArtifactFrame({
            accountId: params.accountId,
            input,
        });

        const config = resolveBrowserArtifactCapabilityConfig();
        if (!config) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_hosting_unsupported",
            );
        }
        const minted = mintBrowserArtifactCapability({
            config,
            claim: {
                accountId: params.accountId,
                release: input.release,
                contributionId: input.contributionId,
                tier: input.tier,
                platform: input.platform,
                artifactId: current.link.artifactId,
                artifactDigest: input.expectedArtifactDigest,
                hostedWebScope: {
                    profile: current.hostedWebPolicy.profile,
                    assetRootId: current.hostedWebPolicy.assetRootId,
                    entryPath: current.hostedWebPolicy.entryPath,
                },
            },
            nowMs: Date.now(),
        });
        if (!minted) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_invalid_content",
            );
        }
        const url = createBrowserArtifactCapabilityUrl({
            artifactOrigin: config.artifactOrigin,
            capability: minted.capability,
        });
        if (!url) {
            throw new PluginAvailabilityOperationError(
                "plugin_ui_artifact_hosting_unsupported",
            );
        }
        return PluginAvailabilityUiArtifactBrowserFrameIssueActionOutputV1Schema.parse({
            url,
            expiresAt: minted.expiresAt,
        });
    }

    /**
     * Resolves one anonymous static response from a verified stateless frame
     * capability. The bearer path is never enough by itself: current Account
     * mode, hosting intent, exact Artifact link, archive integrity, deployment
     * origins, and the canonical generated-Web policy are all rechecked here.
     */
    async function readBrowserArtifactFrame(params: Readonly<{
        capability: string;
        requestPath: string;
        request: Readonly<{
            protocol?: unknown;
            host?: unknown;
        }>;
    }>): Promise<PluginAvailabilityBrowserArtifactFrameResponse> {
        const config = resolveBrowserArtifactCapabilityConfig();
        if (!config || !isBrowserArtifactCapabilityRequestOnArtifactOrigin({
            config,
            request: params.request,
        })) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
        }
        const claim = verifyBrowserArtifactCapability({
            capability: params.capability,
            signingSecret: config.signingSecret,
            nowMs: Date.now(),
        });
        if (
            !claim
            || claim.artifactOrigin !== config.artifactOrigin
            || claim.embeddingOrigin !== config.embeddingOrigin
        ) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
        }

        const current = await openCurrentPlainBrowserArtifactFrame({
            accountId: claim.accountId,
            input: {
                release: claim.release,
                contributionId: claim.contributionId,
                artifactId: claim.artifactId,
                tier: claim.tier,
                platform: claim.platform,
                expectedArtifactDigest: claim.artifactDigest,
            },
        });
        if (
            current.link.artifactId !== claim.artifactId
            || current.link.artifactDigest !== claim.artifactDigest
            || current.hostedWebPolicy.digest !== claim.artifactDigest
            || current.hostedWebPolicy.profile !== claim.hostedWebScope.profile
            || current.hostedWebPolicy.assetRootId !== claim.hostedWebScope.assetRootId
            || current.hostedWebPolicy.entryPath !== claim.hostedWebScope.entryPath
        ) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
        }

        const policy = resolveHostedWebAssetPolicy({
            assetRootId: current.hostedWebPolicy.assetRootId,
            entryPath: current.hostedWebPolicy.entryPath,
            files: current.hostedWebPolicy.files,
            digest: current.hostedWebPolicy.digest,
            routeMode: current.hostedWebPolicy.routeMode,
            requestPath: params.requestPath,
            security: current.hostedWebPolicy.security,
            frameAncestors: [claim.embeddingOrigin],
            sourceMaps: current.hostedWebPolicy.sourceMaps,
            delivery: "ephemeralCapability",
        });
        if (!policy.ok) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
        }
        const bytes = current.archive.files.get(policy.relativePath);
        if (!bytes) {
            throw new PluginAvailabilityOperationError("plugin_ui_artifact_invalid_content");
        }
        return {
            bytes,
            contentType: policy.contentType,
            headers: policy.headers,
        };
    }

    /** Explicit Account-scoped removal retires the classification and its Artifact atomically. */
    async function removePackageAsset(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityPackageAssetRemoveActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityPackageAssetRemoveActionInputV1Schema, params.input);
        return await inTx(async (tx) => {
            const release = await resolveReleaseTx(tx, params.accountId, input.release);
            if (!release) throw new PluginAvailabilityOperationError("plugin_package_asset_not_found");
            const facts = packageAssetFactsFromRow(release);
            const stored = await resolveStoredPackageAssetLinkTx(tx, release.id);
            const link = stored ? packageAssetLinkFromRow(stored, facts.packageAssetArchive) : null;
            const artifact = stored?.packageAssetArtifact;
            if (!artifact || !link) {
                throw new PluginAvailabilityOperationError(
                    "plugin_package_asset_not_found",
                );
            }
            await admitHostedArtifactRemovalAccountModeTx({ tx, accountId: params.accountId,
                dataEncryptionKey: artifact.dataEncryptionKey, kind: "packageAsset" });
            const unlinked = await tx.accountPluginRelease.updateMany({
                where: { id: release.id, accountId: params.accountId, packageAssetArtifactId: link.artifactId },
                data: { packageAssetArtifactId: null },
            });
            if (unlinked.count !== 1) throw new PluginAvailabilityOperationError("plugin_package_asset_conflict");
            const deleted = await tx.artifact.deleteMany({
                where: { id: link.artifactId, accountId: params.accountId },
            });
            if (deleted.count !== 1) throw new PluginAvailabilityOperationError("plugin_package_asset_conflict");
            await markAvailabilityChangedTx(tx, params.accountId, release.pluginId);
            return { removed: true, link };
        }, { /* Exact release-link and Artifact identity guard this quota-reducing removal. */ isolationLevel: "ReadCommitted" });
    }

    async function removeUiArtifact(params: Readonly<{
        accountId: string;
        input: unknown;
    }>): Promise<PluginAvailabilityUiArtifactRemoveActionOutputV1> {
        const input = parseOperationInput(PluginAvailabilityUiArtifactRemoveActionInputV1Schema, params.input);
        return await inTx(async (tx) => {
            const release = await resolveReleaseTx(tx, params.accountId, input.release);
            if (!release) {
                throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
            }
            const link = await tx.accountPluginUiArtifact.findUnique({
                where: {
                    releaseId_contributionId_tier_platform: {
                        releaseId: release.id,
                        contributionId: input.contributionId,
                        tier: input.tier,
                        platform: input.platform,
                    },
                },
                select: {
                    contributionId: true,
                    tier: true,
                    platform: true,
                    artifactId: true,
                    artifactDigest: true,
                    compatibility: true,
                    release: {
                        select: {
                            accountId: true,
                            pluginId: true,
                            version: true,
                        },
                    },
                    artifact: {
                        select: { accountId: true, dataEncryptionKey: true },
                    },
                },
            });
            if (!link || link.artifact.accountId !== params.accountId) {
                throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
            }
            const declaredSlot = releaseFactsFromRow(release).uiSlots.find((slot) => (
                slot.contributionId === input.contributionId
                && slot.artifactId === input.artifactId
                && slot.tier === input.tier
                && slot.platform === input.platform
            ));
            if (!declaredSlot || !isStoredLinkForDeclaredSlot(link, declaredSlot)) {
                throw new PluginAvailabilityOperationError("plugin_ui_artifact_not_found");
            }
            await admitHostedArtifactRemovalAccountModeTx({ tx, accountId: params.accountId,
                dataEncryptionKey: link.artifact.dataEncryptionKey, kind: "ui" });
            const projected = linkFromRow(link, declaredSlot);
            await tx.accountPluginUiArtifact.delete({
                where: { artifactId: link.artifactId },
            });
            const deleted = await tx.artifact.deleteMany({
                where: {
                    id: link.artifactId,
                    accountId: params.accountId,
                },
            });
            if (deleted.count !== 1) {
                throw new PluginAvailabilityOperationError(
                    "plugin_ui_artifact_conflict",
                );
            }
            await markAvailabilityChangedTx(tx, params.accountId, release.pluginId);
            return { removed: true, link: projected };
        }, { /* Exact release-link and Artifact identity guard this quota-reducing removal. */ isolationLevel: "ReadCommitted" });
    }

    return {
        readRelease,
        publishRelease,
        reportMaterializations,
        readMaterializations,
        listIntentIds,
        readIntent,
        setIntent,
        claimCollectionWriters,
        claimCollectionWritersBatch,
        publishUiArtifact,
        readUiArtifact,
        publishPackageAsset,
        readPackageAsset,
        removePackageAsset,
        issueBrowserArtifactFrame,
        readBrowserArtifactFrame,
        removeUiArtifact,
    };
}
