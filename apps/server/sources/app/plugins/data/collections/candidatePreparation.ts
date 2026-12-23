import { publishCollectionSharingRowsChangedInTx, readCollectionRecipientKeysInTx } from "./sharingStorage";
import type { Prisma } from "@prisma/client";
import { PluginAccountPluginIntentV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { PluginCollectionCandidatePreparationErrorV1Schema, PluginCollectionCandidatePreparationRetireRequestV1Schema, PluginCollectionCandidatePreparationRetireResultV1Schema, PluginCollectionCandidatePreparationSourcePageRequestV1Schema, PluginCollectionCandidatePreparationSourcePageResultV1Schema, PluginCollectionCandidatePreparationStageRequestV1Schema, PluginCollectionCandidatePreparationStageResultV1Schema, PluginCollectionProjectionV1Schema, isPluginCollectionSchemaWideningV1, measurePluginCollectionCandidatePreparationStageRequestEncodedBytesV1, normalizePluginAccountCollectionContractsV1, type NormalizedPluginAccountCollectionContractV1, type PluginCollectionCandidatePreparationBindingV1, type PluginCollectionCandidatePreparationRetireResultV1, type PluginCollectionCandidatePreparationSourcePageResultV1, type PluginCollectionCandidatePreparationStageResultV1, type PluginCollectionProjectionV1, type PluginCollectionQuotaDimensionV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PluginCollectionContractRefV1Schema, type PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import { PluginCollectionContentEnvelopeV1Schema, type PluginCollectionContentEnvelopeV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { resolvePluginCollectionMigrationChainV1 } from '@happier-dev/protocol/plugins/data/collectionContributionV1';
import { PluginUiArtifactDigestV1Schema } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { z } from "zod/mini";
import { createReleaseLessDeclarationV1, type ReleaseLessDeclarationV1 } from "@/app/plugins/availability/currentDeclaration";

import { acquireAccountEncryptionTransitionFenceInTx, type ReadyAccountEncryptionTransitionFence } from "@/app/encryption/accountEncryptionTransition";
import { areAccountScopedWritesAllowedForFence } from "@/app/encryption/accountScopedWritePolicy";
import type { AccountAdmissionIntent } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { readPluginsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import {
    PluginCollectionContractMaterializationError,
    PluginCollectionWriterReadinessError,
    readMaterializedPluginCollectionContract,
    resolveMaterializedPluginCollectionContractsTx,
    type MaterializedPluginCollectionContract,
} from "./contracts";
import {
    advancePluginCollectionRevision,
    assertNoActiveUniqueCollectionRelationDuplicatesInTx,
    assertPluginCollectionStoredContentForAccountTransition,
    derivePluginCollectionRelationReplacement,
    finalizePluginCollectionDerivedStateForPromotionInTx,
    preparePluginCollectionDerivedStateForPromotionInTx,
    retireSupersededPluginCollectionIndexStatesInTx,
    preparePluginCollectionRelationReplacementInTx,
    resolveDerivedCollectionInTx,
    retirePluginCollectionRelationsForSourceCollectionInTx,
    readPluginCollectionAccountScopedWrites,
    PluginCollectionMutationOperationError,
    type ResolvedWritableCollection,
} from "./mutation";
import {
    materializeCandidatePromotionSetwiseInTx,
    prepareCandidatePromotionMaterializedRows,
} from "./candidatePreparationPromotion";
import { transferPluginCollectionUsageContractInTx } from "./usageTotals";
import { retirePluginCollectionCandidatePreparationStagesTx } from "./candidatePreparationLifecycle";
import {
    extendPluginCollectionAccountActivationUsageWithStoredRows,
    findPluginCollectionActivationQuotaIncompatibility,
    findPluginCollectionBatchQuotaIncompatibility,
    PluginCollectionQuotaCensusInconsistencyError,
    readPluginCollectionAccountActivationUsageInTx,
    readPluginCollectionAccountCandidateStageUsageInTx,
    type PluginCollectionQuotaIncompatibility,
    type PluginCollectionQuotaPolicy,
} from "./quota";

const CANDIDATE_PREPARATION_BINDING_DOMAIN =
    "happier.plugin.collection-candidate-preparation.binding.v1";
const CANDIDATE_PREPARATION_CURSOR_DOMAIN =
    "happier.plugin.collection-candidate-preparation.source-page.cursor.v1";
const CANDIDATE_PREPARATION_CURSOR_VERSION = 1;
const CANDIDATE_PREPARATION_CURSOR_FINGERPRINT_BYTES = 32;
const CANDIDATE_PREPARATION_CURSOR_HEADER_BYTES =
    1 + CANDIDATE_PREPARATION_CURSOR_FINGERPRINT_BYTES + 2;
const CANDIDATE_PREPARATION_CURSOR_MAX_ROW_DB_ID_BYTES = 1_024;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

type StoredCollectionContract = Readonly<{
    id: string;
    pluginId: string;
    collectionId: string;
    schemaVersion: number;
    contractDigest: string;
    normalizedSchema: unknown;
    indexes: unknown;
    relations: unknown;
    privacyProjection: unknown;
}>;

type ResolvedCandidateContract = Readonly<{
    id: string;
    ref: PluginCollectionContractRefV1;
    contract: NormalizedPluginAccountCollectionContractV1;
}>;

type ResolvedCandidatePreparationBinding = Readonly<{
    encryptionMode: "plain" | "e2ee";
    fence: ReadyAccountEncryptionTransitionFence;
    source: ResolvedCandidateContract;
    target: ResolvedCandidateContract;
    candidateIdentity: string;
}>;

type CandidatePreparationStageQuotaRecord = Readonly<{
    id: string;
    accountId: string;
    pluginId: string;
    collectionId: string;
    rowId: string;
    candidateIdentity: string;
    sourceRowDbId: string;
    sourceContractId: string;
    sourceSchemaVersion: number;
    sourceContractDigest: string;
    sourceRevision: number;
    targetContractId: string;
    targetSchemaVersion: number;
    targetContractDigest: string;
    candidateReleaseVersion: string;
    candidateArtifactDigest: string;
    targetContentEnvelope: unknown;
    targetProjection: unknown;
    targetContract: StoredCollectionContract;
}>;

type CandidatePreparationStageBindingRecord = Omit<CandidatePreparationStageQuotaRecord,
    "targetContentEnvelope" | "targetProjection" | "targetContract"> & Readonly<{ targetContentEnvelope?: unknown }>;

type CandidatePreparationSourcePageRow = Readonly<{
    id: string;
    rowId: string;
    revision: number;
    contentEnvelope: unknown;
    projections: readonly Readonly<{ fieldId: string; typedEncodedValue: string }>[];
}>;

type CandidatePreparationSourceRevisionRow = Readonly<{
    contentEnvelope: unknown;
    id: string;
    rowId: string;
    revision: number;
}>;

function resourceContent(content: unknown): boolean {
    return content !== null && typeof content === 'object' && !Array.isArray(content)
        && 'k' in content && content.k === 'collection';
}
function assertCandidateResourceLayout(source: unknown, target: unknown): void {
    if (resourceContent(source) !== resourceContent(target)) {
        throw new PluginCollectionCandidatePreparationOperationError('collection_candidate_preparation_content_mode_mismatch');
    }
}

type CandidatePreparationStageRevisionRow = Readonly<{
    sourceRowDbId: string;
    sourceRevision: number;
    targetContentEnvelope?: unknown;
}>;

type CandidatePreparationPromotableLiveRow = Readonly<{
    contentEnvelope: unknown;
    id: string;
    rowId: string;
    revision: number;
    contractId: string;
    schemaVersion: number;
    contractDigest: string;
}>;

type CandidatePreparationPromotionStageRow = Readonly<{
    rowId: string;
    candidateIdentity: string;
    candidateArtifactDigest: string;
    sourceRowDbId: string;
    sourceRevision: number;
    targetContentEnvelope: unknown;
    targetProjection: unknown;
}>;

type CandidatePromotionRow = Readonly<{
    id: string;
    rowId: string;
    expectedRevision: number;
    contentEnvelope: PluginCollectionContentEnvelopeV1;
    projection: PluginCollectionProjectionV1;
}>;

type CandidatePreparationProspectiveStage = Readonly<{
    index: number;
    sourceRowDbId: string;
    sourceRevision: number;
    rowId: string;
    target: ResolvedCandidateContract;
    content: unknown;
    projection: PluginCollectionProjectionV1;
    targetContentEnvelope: Prisma.InputJsonValue;
    targetProjection: Prisma.InputJsonValue;
}>;

type CandidatePreparationLiveRow = Readonly<{
    id: string;
    rowId: string;
    revision: number;
    contractId: string;
    schemaVersion: number;
    contractDigest: string;
}>;

type CandidatePreparationStageItemResult = PluginCollectionCandidatePreparationStageResultV1["results"][number];

type CandidatePreparationErrorCode =
    | "collection_candidate_preparation_invalid"
    | "collection_candidate_preparation_unavailable"
    | "collection_candidate_preparation_source_changed"
    | "collection_candidate_preparation_contract_mismatch"
    | "collection_candidate_preparation_content_mode_mismatch"
    | "collection_candidate_preparation_cursor_invalid"
    | "collection_quota_incompatible";

/** Candidate preparation owns only prospective target bytes; it never selects or activates a release. */
export class PluginCollectionCandidatePreparationOperationError extends Error {
    readonly dimension: PluginCollectionQuotaDimensionV1 | undefined;
    readonly effectiveMaximum: number | undefined;

    constructor(
        readonly code: CandidatePreparationErrorCode,
        quota?: PluginCollectionQuotaIncompatibility,
    ) {
        super(code);
        this.name = "PluginCollectionCandidatePreparationOperationError";
        this.dimension = quota?.dimension;
        this.effectiveMaximum = quota?.effectiveMaximum;
    }

    toWireError() {
        if (this.code === "collection_quota_incompatible") {
            if (this.dimension === undefined || this.effectiveMaximum === undefined) {
                throw new Error("Candidate preparation quota incompatibility is missing its effective limit.");
            }
            return PluginCollectionCandidatePreparationErrorV1Schema.parse({
                error: this.code,
                dimension: this.dimension,
                effectiveMaximum: this.effectiveMaximum,
            });
        }
        return PluginCollectionCandidatePreparationErrorV1Schema.parse({ error: this.code });
    }
}

function refsMatch(left: PluginCollectionContractRefV1, right: PluginCollectionContractRefV1): boolean {
    return left.pluginId === right.pluginId
        && left.collectionId === right.collectionId
        && left.schemaVersion === right.schemaVersion
        && left.contractDigest === right.contractDigest;
}

export function candidatePreparationBindingIdentity(input: Readonly<{
    accountId: string;
    binding: PluginCollectionCandidatePreparationBindingV1;
}>): string {
    const { binding } = input;
    return computeCanonicalDomainSeparatedDigest(CANDIDATE_PREPARATION_BINDING_DOMAIN, [
        input.accountId,
        binding.source.pluginId,
        binding.source.collectionId,
        String(binding.source.schemaVersion),
        binding.source.contractDigest,
        binding.target.pluginId,
        binding.target.collectionId,
        String(binding.target.schemaVersion),
        binding.target.contractDigest,
        binding.candidate.releaseVersion,
        binding.candidate.artifactDigest,
    ]);
}

function candidatePreparationCursorFingerprint(input: Readonly<{
    accountId: string;
    binding: PluginCollectionCandidatePreparationBindingV1;
}>): string {
    return computeCanonicalDomainSeparatedDigest(CANDIDATE_PREPARATION_CURSOR_DOMAIN, [
        candidatePreparationBindingIdentity(input),
    ]);
}

function encodeSourcePageCursor(input: Readonly<{
    fingerprint: string;
    lastRowDbId: string;
}>): string {
    const fingerprint = decodeBase64(input.fingerprint, "base64url");
    const rowDbId = textEncoder.encode(input.lastRowDbId);
    if (
        encodeBase64(fingerprint, "base64url") !== input.fingerprint
        || fingerprint.byteLength !== CANDIDATE_PREPARATION_CURSOR_FINGERPRINT_BYTES
        || rowDbId.byteLength === 0
        || rowDbId.byteLength > CANDIDATE_PREPARATION_CURSOR_MAX_ROW_DB_ID_BYTES
    ) {
        throw new Error("Candidate preparation cursor cannot encode an invalid row identity.");
    }
    const bytes = new Uint8Array(CANDIDATE_PREPARATION_CURSOR_HEADER_BYTES + rowDbId.byteLength);
    bytes[0] = CANDIDATE_PREPARATION_CURSOR_VERSION;
    bytes.set(fingerprint, 1);
    new DataView(bytes.buffer).setUint16(
        1 + CANDIDATE_PREPARATION_CURSOR_FINGERPRINT_BYTES,
        rowDbId.byteLength,
        false,
    );
    bytes.set(rowDbId, CANDIDATE_PREPARATION_CURSOR_HEADER_BYTES);
    return encodeBase64(bytes, "base64url");
}

function decodeSourcePageCursor(input: Readonly<{
    cursor: string;
    fingerprint: string;
}>): string {
    try {
        const bytes = decodeBase64(input.cursor, "base64url");
        if (encodeBase64(bytes, "base64url") !== input.cursor) {
            throw new Error("Cursor is not canonical base64url.");
        }
        if (bytes.byteLength < CANDIDATE_PREPARATION_CURSOR_HEADER_BYTES || bytes[0] !== CANDIDATE_PREPARATION_CURSOR_VERSION) {
            throw new Error("Cursor envelope is invalid.");
        }
        const rowDbIdLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(
            1 + CANDIDATE_PREPARATION_CURSOR_FINGERPRINT_BYTES,
            false,
        );
        if (
            rowDbIdLength === 0
            || rowDbIdLength > CANDIDATE_PREPARATION_CURSOR_MAX_ROW_DB_ID_BYTES
            || bytes.byteLength !== CANDIDATE_PREPARATION_CURSOR_HEADER_BYTES + rowDbIdLength
        ) {
            throw new Error("Cursor row identity is invalid.");
        }
        const fingerprint = encodeBase64(
            bytes.slice(1, 1 + CANDIDATE_PREPARATION_CURSOR_FINGERPRINT_BYTES),
            "base64url",
        );
        if (fingerprint !== input.fingerprint) {
            throw new Error("Cursor belongs to another candidate binding.");
        }
        const rowDbIdBytes = bytes.slice(CANDIDATE_PREPARATION_CURSOR_HEADER_BYTES);
        const rowDbId = textDecoder.decode(rowDbIdBytes);
        const reencodedRowDbIdBytes = textEncoder.encode(rowDbId);
        if (
            rowDbId.length === 0
            || reencodedRowDbIdBytes.byteLength !== rowDbIdBytes.byteLength
            || !rowDbIdBytes.every((value, index) => reencodedRowDbIdBytes[index] === value)
        ) {
            throw new Error("Cursor row identity is not canonical UTF-8.");
        }
        return rowDbId;
    } catch {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_cursor_invalid",
        );
    }
}

const RELEASE_CONTRACTS_SCHEMA = z.array(PluginCollectionContractRefV1Schema).check(z.maxLength(32));

function parseReleaseContracts(value: unknown): readonly PluginCollectionContractRefV1[] {
    const parsed = RELEASE_CONTRACTS_SCHEMA.safeParse(value);
    if (!parsed.success) {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_contract_mismatch",
        );
    }
    return parsed.data;
}

async function readExactCandidateContractInTx(input: Readonly<{
    tx: Tx;
    ref: PluginCollectionContractRefV1;
}>): Promise<ResolvedCandidateContract> {
    const persisted = await input.tx.pluginCollectionContract.findFirst({
        where: {
            pluginId: input.ref.pluginId,
            collectionId: input.ref.collectionId,
            schemaVersion: input.ref.schemaVersion,
            contractDigest: input.ref.contractDigest,
        },
        select: {
            id: true,
            pluginId: true,
            collectionId: true,
            schemaVersion: true,
            contractDigest: true,
            normalizedSchema: true,
            indexes: true,
            relations: true,
            privacyProjection: true,
        },
    });
    if (!persisted) {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_contract_mismatch",
        );
    }
    try {
        const contract = readMaterializedPluginCollectionContract(persisted as StoredCollectionContract);
        if (!refsMatch(contract, input.ref)) {
            throw new Error("Persisted contract did not reconstruct to the requested exact reference.");
        }
        return { id: persisted.id, ref: input.ref, contract };
    } catch {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_contract_mismatch",
        );
    }
}

/**
 * Candidate callers need a declared callback chain only when there is a live
 * incumbent row to transform. An empty collection can adopt a new target
 * contract directly, including one that intentionally does not read the old
 * schema version.
 */
function assertCandidatePreparationMigrationAvailable(input: Readonly<{
    source: ResolvedCandidateContract;
    target: ResolvedCandidateContract;
}>): void {
    if (refsMatch(input.source.ref, input.target.ref)) return;
    if (resolvePluginCollectionMigrationChainV1({
        sourceSchemaVersion: input.source.ref.schemaVersion,
        targetSchemaVersion: input.target.contract.schemaVersion,
        readableSchemaVersions: input.target.contract.readableSchemaVersions,
        migrations: input.target.contract.migrations,
    }) === null) {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_contract_mismatch",
        );
    }
}

/**
 * Resolves the prospective source/target binding at the authenticated Account
 * boundary. The current intent authorizes the incumbent source only; the
 * candidate release authorizes the target only. Neither grants activation.
 */
async function resolveCandidatePreparationBindingInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    binding: PluginCollectionCandidatePreparationBindingV1;
    intent: AccountAdmissionIntent;
}>): Promise<ResolvedCandidatePreparationBinding> {
    const fence = await acquireAccountEncryptionTransitionFenceInTx(input.tx, input.accountId, input.intent);
    if (fence.status === "account_not_found") {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_unavailable",
        );
    }
    if (fence.status === "account_inconsistent") {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_content_mode_mismatch",
        );
    }

    const intent = await input.tx.accountPluginIntent.findUnique({
        where: {
            accountId_pluginId: {
                accountId: input.accountId,
                pluginId: input.binding.source.pluginId,
            },
        },
        select: {
            pluginId: true,
            desiredVersion: true,
            enabled: true,
            offlineUiHosting: true,
            writableCollections: true,
            revision: true,
            releaseLessDeclaration: true,
        },
    });
    if (!intent) {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_unavailable",
        );
    }
    const currentIntent = PluginAccountPluginIntentV1Schema.safeParse({
        pluginId: intent.pluginId,
        desiredVersion: intent.desiredVersion,
        enabled: intent.enabled,
        offlineUiHosting: intent.offlineUiHosting,
        writableCollections: intent.writableCollections,
        revision: intent.revision.toString(),
    });
    if (
        !currentIntent.success
        || !currentIntent.data.writableCollections.some((ref) => refsMatch(ref, input.binding.source))
    ) {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_unavailable",
        );
    }

    const releaseLessManifest = input.binding.candidate.releaseLessManifest;
    if (releaseLessManifest) {
        const declaration = createReleaseLessDeclarationV1(releaseLessManifest);
        const targets = normalizePluginAccountCollectionContractsV1({
            pluginId: releaseLessManifest.id,
            contributions: releaseLessManifest.contributes.accountCollections,
        });
        if (
            currentIntent.data.desiredVersion !== null
            || releaseLessManifest.id !== input.binding.target.pluginId
            || releaseLessManifest.version !== input.binding.candidate.releaseVersion
            || declaration.manifestDigestSha256 !== input.binding.candidate.artifactDigest
            || input.binding.target.schemaVersion <= input.binding.source.schemaVersion
            || !targets.some((ref) => refsMatch(ref, input.binding.target))
        ) {
            throw new PluginCollectionCandidatePreparationOperationError("collection_candidate_preparation_contract_mismatch");
        }
    } else {
        const sourceRelease = currentIntent.data.desiredVersion === null
            ? null
            : await input.tx.accountPluginRelease.findUnique({
                where: {
                    accountId_pluginId_version: {
                        accountId: input.accountId,
                        pluginId: input.binding.source.pluginId,
                        version: currentIntent.data.desiredVersion,
                    },
                },
                select: { pluginId: true, version: true, collectionContracts: true },
            });
        const targetRelease = await input.tx.accountPluginRelease.findUnique({
            where: {
                accountId_pluginId_version: {
                    accountId: input.accountId,
                    pluginId: input.binding.target.pluginId,
                    version: input.binding.candidate.releaseVersion,
                },
            },
            select: { pluginId: true, version: true, collectionContracts: true },
        });
        if (
            (currentIntent.data.desiredVersion !== null && (
                !sourceRelease
                || sourceRelease.pluginId !== input.binding.source.pluginId
                || sourceRelease.version !== currentIntent.data.desiredVersion
                || !parseReleaseContracts(sourceRelease.collectionContracts).some((ref) => refsMatch(ref, input.binding.source))
            ))
            || !targetRelease
            || targetRelease.pluginId !== input.binding.target.pluginId
            || targetRelease.version !== input.binding.candidate.releaseVersion
            || !parseReleaseContracts(targetRelease.collectionContracts).some((ref) => refsMatch(ref, input.binding.target))
        ) {
            throw new PluginCollectionCandidatePreparationOperationError("collection_candidate_preparation_contract_mismatch");
        }
    }

    const source = await readExactCandidateContractInTx({ tx: input.tx, ref: input.binding.source });
    const target = await readExactCandidateContractInTx({ tx: input.tx, ref: input.binding.target });
    return {
        encryptionMode: fence.account.currentness.encryptionMode,
        fence,
        source,
        target,
        candidateIdentity: candidatePreparationBindingIdentity(input),
    };
}

function sourceProjectionEntries(input: PluginCollectionProjectionV1): readonly Readonly<{
    fieldId: string;
    typedEncodedValue: string;
}>[] {
    return Object.entries(input).map(([fieldId, value]) => {
        const typedEncodedValue = JSON.stringify(value);
        if (typedEncodedValue === undefined) {
            throw new PluginCollectionCandidatePreparationOperationError(
                "collection_candidate_preparation_invalid",
            );
        }
        return { fieldId, typedEncodedValue };
    });
}

function validateCandidateTarget(input: Readonly<{
    target: ResolvedCandidateContract;
    encryptionMode: "plain" | "e2ee";
    rowId: string;
    content: unknown;
    projection: PluginCollectionProjectionV1;
}>): Readonly<{
    content: PluginCollectionContentEnvelopeV1;
    projection: PluginCollectionProjectionV1;
}> {
    try {
        return assertPluginCollectionStoredContentForAccountTransition({
            contract: input.target.contract,
            encryptionMode: input.encryptionMode,
            rowId: input.rowId,
            contentEnvelope: input.content,
            projections: sourceProjectionEntries(input.projection),
        });
    } catch (error) {
        if (error instanceof PluginCollectionMutationOperationError) {
            if (error.code === "collection_content_mode_mismatch") {
                throw new PluginCollectionCandidatePreparationOperationError(
                    "collection_candidate_preparation_content_mode_mismatch",
                );
            }
            if (error.code === "collection_contract_inconsistent") {
                throw new PluginCollectionCandidatePreparationOperationError(
                    "collection_candidate_preparation_contract_mismatch",
                );
            }
        }
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_invalid",
        );
    }
}

function readValidatedSourceRow(input: Readonly<{
    source: ResolvedCandidateContract;
    encryptionMode: "plain" | "e2ee";
    row: Readonly<{
        rowId: string;
        contentEnvelope: unknown;
        projections: readonly Readonly<{ fieldId: string; typedEncodedValue: string }>[];
    }>;
}>): Readonly<{
    content: unknown;
    projection: PluginCollectionProjectionV1;
}> {
    try {
        return assertPluginCollectionStoredContentForAccountTransition({
            contract: input.source.contract,
            encryptionMode: input.encryptionMode,
            rowId: input.row.rowId,
            contentEnvelope: input.row.contentEnvelope,
            projections: input.row.projections,
        });
    } catch (error) {
        if (
            error instanceof PluginCollectionMutationOperationError
            && error.code === "collection_content_mode_mismatch"
        ) {
            throw new PluginCollectionCandidatePreparationOperationError(
                "collection_candidate_preparation_content_mode_mismatch",
            );
        }
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_contract_mismatch",
        );
    }
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_invalid",
        );
    }
    return JSON.parse(serialized) as Prisma.InputJsonValue;
}

function candidateStageBindingFacts(input: Readonly<{
    accountId: string;
    source: PluginCollectionContractRefV1;
    target: PluginCollectionContractRefV1;
    sourceContractId?: string;
    targetContractId?: string;
    candidateIdentity?: string;
    candidateReleaseVersion: string;
    candidateArtifactDigest?: string;
}>): Readonly<Record<string, string | number>> {
    return {
        accountId: input.accountId,
        pluginId: input.source.pluginId,
        collectionId: input.source.collectionId,
        sourceSchemaVersion: input.source.schemaVersion,
        sourceContractDigest: input.source.contractDigest,
        targetSchemaVersion: input.target.schemaVersion,
        targetContractDigest: input.target.contractDigest,
        candidateReleaseVersion: input.candidateReleaseVersion,
        ...(input.sourceContractId === undefined ? {} : { sourceContractId: input.sourceContractId }),
        ...(input.targetContractId === undefined ? {} : { targetContractId: input.targetContractId }),
        ...(input.candidateIdentity === undefined ? {} : { candidateIdentity: input.candidateIdentity }),
        ...(input.candidateArtifactDigest === undefined
            ? {}
            : { candidateArtifactDigest: input.candidateArtifactDigest }),
    };
}

function exactStageWhere(input: Readonly<{
    accountId: string;
    resolved: ResolvedCandidatePreparationBinding;
    binding: PluginCollectionCandidatePreparationBindingV1;
    sourceRowDbId: string;
    sourceRevision: number;
}>): Prisma.PluginCollectionCandidatePreparationStageWhereInput {
    return {
        ...candidateStageBindingFacts({
            accountId: input.accountId,
            source: input.resolved.source.ref,
            target: input.resolved.target.ref,
            sourceContractId: input.resolved.source.id,
            targetContractId: input.resolved.target.id,
            candidateIdentity: input.resolved.candidateIdentity,
            candidateReleaseVersion: input.binding.candidate.releaseVersion,
            candidateArtifactDigest: input.binding.candidate.artifactDigest,
        }),
        sourceRowDbId: input.sourceRowDbId,
        sourceRevision: input.sourceRevision,
    };
}

function stageMatchesExactBinding(input: Readonly<{
    stage: CandidatePreparationStageBindingRecord;
    accountId: string;
    resolved: ResolvedCandidatePreparationBinding;
    binding: PluginCollectionCandidatePreparationBindingV1;
    sourceRowDbId: string;
    sourceRevision: number;
}>): boolean {
    const expected = {
        ...candidateStageBindingFacts({
            accountId: input.accountId,
            source: input.resolved.source.ref,
            target: input.resolved.target.ref,
            sourceContractId: input.resolved.source.id,
            targetContractId: input.resolved.target.id,
            candidateIdentity: input.resolved.candidateIdentity,
            candidateReleaseVersion: input.binding.candidate.releaseVersion,
            candidateArtifactDigest: input.binding.candidate.artifactDigest,
        }),
        sourceRowDbId: input.sourceRowDbId,
        sourceRevision: input.sourceRevision,
    };
    return Object.entries(expected).every(([field, value]) => (
        input.stage[field as keyof CandidatePreparationStageBindingRecord] === value
    ));
}

function stageProjectionEntries(value: unknown): readonly Readonly<{
    fieldId: string;
    typedEncodedValue: string;
}>[] {
    const projection = PluginCollectionProjectionV1Schema.parse(value);
    return sourceProjectionEntries(projection);
}

function quotaPolicyIdentity(contract: NormalizedPluginAccountCollectionContractV1): string {
    return `${contract.pluginId}\u0000${contract.collectionId}\u0000${contract.contractDigest}`;
}

function addCandidateQuotaPolicy(
    policies: Map<string, PluginCollectionQuotaPolicy>,
    contract: NormalizedPluginAccountCollectionContractV1,
): void {
    const policy: PluginCollectionQuotaPolicy = {
        pluginId: contract.pluginId,
        collectionId: contract.collectionId,
        quota: contract.quota,
    };
    const key = quotaPolicyIdentity(contract);
    const existing = policies.get(key);
    if (
        existing
        && JSON.stringify(existing.quota) !== JSON.stringify(policy.quota)
    ) {
        throw new PluginCollectionCandidatePreparationOperationError(
            "collection_candidate_preparation_contract_mismatch",
        );
    }
    policies.set(key, policy);
}

async function readCandidateStageQuotaSnapshotInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
}>): Promise<readonly CandidatePreparationStageQuotaRecord[]> {
    return await input.tx.pluginCollectionCandidatePreparationStage.findMany({
        where: { accountId: input.accountId },
        select: {
            id: true,
            accountId: true,
            pluginId: true,
            collectionId: true,
            rowId: true,
            candidateIdentity: true,
            sourceRowDbId: true,
            sourceContractId: true,
            sourceSchemaVersion: true,
            sourceContractDigest: true,
            sourceRevision: true,
            targetContractId: true,
            targetSchemaVersion: true,
            targetContractDigest: true,
            candidateReleaseVersion: true,
            candidateArtifactDigest: true,
            targetContentEnvelope: true,
            targetProjection: true,
            targetContract: {
                select: {
                    id: true,
                    pluginId: true,
                    collectionId: true,
                    schemaVersion: true,
                    contractDigest: true,
                    normalizedSchema: true,
                    indexes: true,
                    relations: true,
                    privacyProjection: true,
                },
            },
        },
    });
}

async function assertCandidateStageBatchQuotaInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    deployment: ReturnType<typeof readPluginsFeatureEnv>["collectionLimits"];
    prospective: readonly CandidatePreparationProspectiveStage[];
    candidateIdentity: string;
}>): Promise<void> {
    try {
        const postgres = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres";
        const usage = postgres
            ? await readPluginCollectionAccountCandidateStageUsageInTx(input)
            : await readPluginCollectionAccountActivationUsageInTx({
                tx: input.tx, accountId: input.accountId, deployment: input.deployment,
            });
        const stages = postgres ? [] : await readCandidateStageQuotaSnapshotInTx(input);
        const policies = new Map<string, PluginCollectionQuotaPolicy>();
        for (const persisted of usage.contracts.values()) {
            addCandidateQuotaPolicy(policies, readMaterializedPluginCollectionContract(
                persisted as StoredCollectionContract,
            ));
        }
        const stageRows = stages.map((stage) => {
            const contract = readMaterializedPluginCollectionContract(
                stage.targetContract as StoredCollectionContract,
            );
            if (contract.pluginId !== stage.pluginId || contract.collectionId !== stage.collectionId) {
                throw new PluginCollectionCandidatePreparationOperationError(
                    "collection_candidate_preparation_contract_mismatch",
                );
            }
            addCandidateQuotaPolicy(policies, contract);
            return {
                storageKey: `\u0000candidate-stage:${stage.id}`,
                pluginId: stage.pluginId,
                collectionId: stage.collectionId,
                rowId: stage.rowId,
                contentEnvelope: stage.targetContentEnvelope,
                projections: stageProjectionEntries(stage.targetProjection),
            };
        });
        for (const prospective of input.prospective) {
            addCandidateQuotaPolicy(policies, prospective.target.contract);
        }
        const prospectiveUsage = extendPluginCollectionAccountActivationUsageWithStoredRows({
            usage,
            rows: [
                ...stageRows,
                ...input.prospective.map((prospective) => ({
                    storageKey: `\u0000candidate-stage:prospective:${input.candidateIdentity}:${prospective.sourceRowDbId}:${prospective.target.id}`,
                    pluginId: prospective.target.ref.pluginId,
                    collectionId: prospective.target.ref.collectionId,
                    rowId: prospective.rowId,
                    contentEnvelope: prospective.content,
                    projections: sourceProjectionEntries(prospective.projection),
                })),
            ],
        });
        const incompatibility = findPluginCollectionActivationQuotaIncompatibility({
            deployment: input.deployment,
            usage: prospectiveUsage,
            collections: [...policies.values()],
            // Candidate preparation owns no derived index state. Final
            // promotion rebuilds those entries and performs the existing full
            // prefix-index re-census before Availability can publish.
            prefixUsage: [],
        });
        if (incompatibility) {
            throw new PluginCollectionCandidatePreparationOperationError(
                "collection_quota_incompatible",
                incompatibility,
            );
        }
    } catch (error) {
        if (error instanceof PluginCollectionCandidatePreparationOperationError) throw error;
        if (
            error instanceof PluginCollectionContractMaterializationError
            || error instanceof PluginCollectionQuotaCensusInconsistencyError
        ) {
            throw new PluginCollectionCandidatePreparationOperationError(
                "collection_candidate_preparation_contract_mismatch",
            );
        }
        throw error;
    }
}

type CandidatePromotionCurrentIntent = Readonly<{
    pluginId: string;
    desiredVersion: string | null;
    enabled: boolean;
    offlineUiHosting: string;
    writableCollections: unknown;
    revision: bigint;
}>;

function promotionNotReady(): never {
    throw new PluginCollectionWriterReadinessError("collection_writer_contract_not_ready");
}

function promotionIntent(input: CandidatePromotionCurrentIntent): ReturnType<typeof PluginAccountPluginIntentV1Schema.parse> {
    const parsed = PluginAccountPluginIntentV1Schema.safeParse({
        pluginId: input.pluginId,
        desiredVersion: input.desiredVersion,
        enabled: input.enabled,
        offlineUiHosting: input.offlineUiHosting,
        writableCollections: input.writableCollections,
        revision: input.revision.toString(),
    });
    if (!parsed.success) promotionNotReady();
    return parsed.data;
}

function isExactPersistedRef(input: Readonly<{
    row: Readonly<{
        contractId: string;
        schemaVersion: number;
        contractDigest: string;
    }>;
    materialized: ResolvedCandidateContract;
}>): boolean {
    return input.row.contractId === input.materialized.id
        && input.row.schemaVersion === input.materialized.ref.schemaVersion
        && input.row.contractDigest === input.materialized.ref.contractDigest;
}

async function assertLiveRowsMatchExactPersistedRefInTx(input: Readonly<{
    tx: Tx;
    liveRowWhere: Readonly<{
        accountId: string;
        pluginId: string;
        collectionId: string;
        deletedAt: null;
    }>;
    materialized: ResolvedCandidateContract;
}>): Promise<void> {
    const mismatched = await input.tx.pluginCollectionRow.findFirst({
        where: {
            ...input.liveRowWhere,
            OR: [
                { contractId: { not: input.materialized.id } },
                { schemaVersion: { not: input.materialized.ref.schemaVersion } },
                { contractDigest: { not: input.materialized.ref.contractDigest } },
            ],
        },
        select: { id: true },
    });
    if (mismatched) {
        promotionNotReady();
    }
}

function buildCandidatePromotionRows(input: Readonly<{
    accountId: string;
    source: ResolvedCandidateContract;
    target: ResolvedCandidateContract;
    targetReleaseVersion: string;
    selectedCandidateIdentity: string;
    encryptionMode: "plain" | "e2ee";
    liveRows: readonly CandidatePreparationPromotableLiveRow[];
    stages: readonly CandidatePreparationPromotionStageRow[];
}>): readonly CandidatePromotionRow[] {
    if (input.liveRows.some((row) => !isExactPersistedRef({ row, materialized: input.source }))) {
        promotionNotReady();
    }
    if (input.stages.length !== input.liveRows.length) promotionNotReady();
    const stageBySourceRowId = new Map(input.stages.map((stage) => [stage.sourceRowDbId, stage]));
    if (stageBySourceRowId.size !== input.liveRows.length) promotionNotReady();
    return input.liveRows.map((row) => {
        const stage = stageBySourceRowId.get(row.id);
        if (!stage || stage.sourceRevision !== row.revision || stage.rowId !== row.rowId) {
            promotionNotReady();
        }
        const candidateArtifactDigest = PluginUiArtifactDigestV1Schema.safeParse(
            stage.candidateArtifactDigest,
        );
        if (!candidateArtifactDigest.success) promotionNotReady();
        const expectedIdentity = candidatePreparationBindingIdentity({
            accountId: input.accountId,
            binding: {
                source: input.source.ref,
                target: input.target.ref,
                candidate: {
                    releaseVersion: input.targetReleaseVersion,
                    artifactDigest: candidateArtifactDigest.data,
                },
            },
        });
        if (
            stage.candidateIdentity !== input.selectedCandidateIdentity
            || stage.candidateIdentity !== expectedIdentity
        ) promotionNotReady();
        let targetValue: ReturnType<typeof validateCandidateTarget>;
        try {
            targetValue = validateCandidateTarget({
                target: input.target,
                encryptionMode: input.encryptionMode,
                rowId: row.rowId,
                content: stage.targetContentEnvelope,
                projection: PluginCollectionProjectionV1Schema.parse(stage.targetProjection),
            });
        } catch (error) {
            if (error instanceof PluginCollectionCandidatePreparationOperationError) promotionNotReady();
            throw error;
        }
        assertCandidateResourceLayout(row.contentEnvelope, targetValue.content);
        return {
            id: row.id,
            rowId: row.rowId,
            expectedRevision: row.revision,
            contentEnvelope: targetValue.content,
            projection: targetValue.projection,
        };
    });
}

/**
 * Adopts only the durable contract identity for the one evolution whose
 * physical row/index semantics are proven unchanged. Availability owns the
 * enclosing intent transaction, so any late intent CAS loss rolls these
 * metadata updates back with it. Payload, revision, projections, index
 * entries, and relations remain untouched.
 */
async function adoptCompatibleSchemaContractIdentityInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    encryptionMode: "plain" | "e2ee";
    source: ResolvedCandidateContract;
    target: ResolvedCandidateContract;
    liveRowCount: number;
}>): Promise<void> {
    let sourceDerived: ResolvedWritableCollection;
    try {
        sourceDerived = await resolveDerivedCollectionInTx({
            tx: input.tx,
            accountId: input.accountId,
            encryptionMode: input.encryptionMode,
            contractId: input.source.id,
            contract: input.source.contract,
        });
    } catch (error) {
        if (error instanceof PluginCollectionMutationOperationError) promotionNotReady();
        throw error;
    }

    const adoptedRows = await input.tx.pluginCollectionRow.updateMany({
        where: {
            accountId: input.accountId,
            pluginId: input.source.ref.pluginId,
            collectionId: input.source.ref.collectionId,
            contractId: input.source.id,
            schemaVersion: input.source.ref.schemaVersion,
            contractDigest: input.source.ref.contractDigest,
            deletedAt: null,
        },
        data: {
            contractId: input.target.id,
            schemaVersion: input.target.ref.schemaVersion,
            contractDigest: input.target.ref.contractDigest,
        },
    });
    if (adoptedRows.count !== input.liveRowCount) promotionNotReady();
    await transferPluginCollectionUsageContractInTx({
        tx: input.tx,
        accountId: input.accountId,
        fromContractId: input.source.id,
        toContractId: input.target.id,
        rows: adoptedRows.count,
    });

    const targetStates: Array<{
        id: string;
        indexId: string;
        contractId: string;
        contractDigest: string;
        buildState: string;
        indexedThroughRevision: number | null;
    }> = [];
    for (const indexIdChunk of portableQueryChunks({
        values: sourceDerived.indexStates.map(state => state.indexId),
        bindingsPerValue: 1,
        fixedBindings: 4,
    })) {
        targetStates.push(...await input.tx.pluginCollectionIndexState.findMany({
            where: {
                accountId: input.accountId,
                pluginId: input.target.ref.pluginId,
                collectionId: input.target.ref.collectionId,
                contractDigest: input.target.ref.contractDigest,
                indexId: { in: [...indexIdChunk] },
            },
            select: {
                id: true,
                indexId: true,
                contractId: true,
                contractDigest: true,
                buildState: true,
                indexedThroughRevision: true,
            },
        }));
    }
    for (const state of targetStates) {
        if (
            state.contractId !== input.target.id
            || state.contractDigest !== input.target.ref.contractDigest
            || state.buildState !== "ready"
            || state.indexedThroughRevision !== 0
        ) {
            promotionNotReady();
        }
    }
    for (const stateIdChunk of portableQueryChunks({ values: targetStates.map(state => state.id), bindingsPerValue: 1 })) {
        const nonemptyTargets = await input.tx.pluginCollectionIndexEntry.findFirst({
            where: { indexStateId: { in: [...stateIdChunk] } },
            select: { id: true },
        });
        if (nonemptyTargets) promotionNotReady();
    }
    const targetStateByIndex = new Map(targetStates.map(state => [state.indexId, state]));
    for (const state of sourceDerived.indexStates) {
        const targetState = targetStateByIndex.get(state.indexId);
        if (targetState) {
            const retiredTargetState = await input.tx.pluginCollectionIndexState.deleteMany({
                where: {
                    id: targetState.id,
                    accountId: input.accountId,
                    pluginId: input.target.ref.pluginId,
                    collectionId: input.target.ref.collectionId,
                    indexId: state.indexId,
                    contractId: input.target.id,
                    contractDigest: input.target.ref.contractDigest,
                    buildState: "ready",
                    indexedThroughRevision: 0,
                },
            });
            if (retiredTargetState.count !== 1) promotionNotReady();
        }
        const adoptedState = await input.tx.pluginCollectionIndexState.updateMany({
            where: {
                id: state.id,
                accountId: input.accountId,
                pluginId: input.source.ref.pluginId,
                collectionId: input.source.ref.collectionId,
                contractId: input.source.id,
                contractDigest: input.source.ref.contractDigest,
                buildState: "ready",
                indexedThroughRevision: state.indexedThroughRevision,
            },
            data: {
                contractId: input.target.id,
                contractDigest: input.target.ref.contractDigest,
            },
        });
        if (adoptedState.count !== 1) promotionNotReady();
    }
    await retireSupersededPluginCollectionIndexStatesInTx({ tx: input.tx, accountId: input.accountId, contract: input.target.contract });

    try {
        await resolveDerivedCollectionInTx({
            tx: input.tx,
            accountId: input.accountId,
            encryptionMode: input.encryptionMode,
            contractId: input.target.id,
            contract: input.target.contract,
        });
    } catch (error) {
        if (error instanceof PluginCollectionMutationOperationError) promotionNotReady();
        throw error;
    }
}

/**
 * Re-censuses and promotes one fully prepared candidate only while
 * Availability owns the surrounding intent CAS transaction. It cannot select
 * a release, expose staged bytes, or publish an intent by itself.
 */
export async function promotePluginCollectionCandidatePreparationInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    currentIntent: CandidatePromotionCurrentIntent | null;
    targetReleaseVersion: string | null;
    targetReleaseLessDeclaration?: ReleaseLessDeclarationV1 | null;
    targetContracts: readonly PluginCollectionContractRefV1[];
    materialized?: readonly MaterializedPluginCollectionContract[];
}>): Promise<Readonly<{
    contracts: readonly ResolvedCandidateContract[];
    promoted: boolean;
}> | undefined> {
    const targetReleaseVersion = input.targetReleaseVersion ?? input.targetReleaseLessDeclaration?.manifest.version;
    if (!input.currentIntent || targetReleaseVersion === undefined) return;
    const currentIntent = promotionIntent(input.currentIntent);
    if (currentIntent.pluginId !== input.pluginId) promotionNotReady();
    const targetCollectionIdentities = new Set(input.targetContracts.map((ref) => (
        `${ref.pluginId}\u0000${ref.collectionId}`
    )));
    if (currentIntent.writableCollections.some((ref) => (
        !targetCollectionIdentities.has(`${ref.pluginId}\u0000${ref.collectionId}`)
    ))) {
        // Releasing a Collection is a separate destructive-retirement flow.
        // An ordinary non-null target release cannot silently orphan a current
        // Collection, even when it currently has no live rows to promote.
        promotionNotReady();
    }
    const fence = await acquireAccountEncryptionTransitionFenceInTx(input.tx, input.accountId, "serializing");
    if (fence.status !== "ready") promotionNotReady();

    const changesByCollection = new Map<string, {
        pluginId: string;
        collectionId: string;
        contractDigest: string;
        revision: number;
    }>();

    const resolveTarget = await resolveMaterializedPluginCollectionContractsTx(input.tx, input.targetContracts, input.materialized);
    const writableCollectionsById = new Map(
        currentIntent.writableCollections.map((candidate) => [candidate.collectionId, candidate]),
    );
    const contracts: ResolvedCandidateContract[] = [];
    let promoted = false;
    for (const targetRef of input.targetContracts) {
        let target: ResolvedCandidateContract;
        try {
            target = resolveTarget(targetRef);
        } catch (error) {
            if (error instanceof PluginCollectionWriterReadinessError) {
                promotionNotReady();
            }
            throw error;
        }
        contracts.push(target);
        const sourceRef = writableCollectionsById.get(targetRef.collectionId);
        const maximumBatchRows = readPluginsFeatureEnv(process.env).collectionLimits.maxBatchRows;
        const liveRowWhere = {
            accountId: input.accountId,
            pluginId: input.pluginId,
            collectionId: targetRef.collectionId,
            deletedAt: null,
        };
        const liveRowCount = await input.tx.pluginCollectionRow.count({ where: liveRowWhere });

        if (!sourceRef || refsMatch(sourceRef, targetRef)) {
            if (liveRowCount > 0) {
                await assertLiveRowsMatchExactPersistedRefInTx({
                    tx: input.tx,
                    liveRowWhere,
                    materialized: target,
                });
            }
            continue;
        }

        let source: ResolvedCandidateContract;
        try {
            source = await readExactCandidateContractInTx({ tx: input.tx, ref: sourceRef });
        } catch (error) {
            if (error instanceof PluginCollectionCandidatePreparationOperationError) {
                promotionNotReady();
            }
            throw error;
        }
        if (liveRowCount === 0) continue;
        if (isPluginCollectionSchemaWideningV1({
            source: source.contract,
            target: target.contract,
        })) {
            await assertLiveRowsMatchExactPersistedRefInTx({
                tx: input.tx,
                liveRowWhere,
                materialized: source,
            });
            await adoptCompatibleSchemaContractIdentityInTx({
                tx: input.tx,
                accountId: input.accountId,
                encryptionMode: fence.account.currentness.encryptionMode,
                source,
                target,
                liveRowCount,
            });
            promoted = true;
            await publishCollectionSharingRowsChangedInTx(input.tx, { accountId: input.accountId,
                pluginId: target.ref.pluginId, collectionId: target.ref.collectionId });
            continue;
        }
        if (resolvePluginCollectionMigrationChainV1({
            sourceSchemaVersion: source.ref.schemaVersion,
            targetSchemaVersion: target.contract.schemaVersion,
            readableSchemaVersions: target.contract.readableSchemaVersions,
            migrations: target.contract.migrations,
        }) === null) {
            promotionNotReady();
        }

        const completeCandidateIdentities = await input.tx.pluginCollectionCandidatePreparationStage.groupBy({
            by: ["candidateIdentity"],
            where: {
                ...candidateStageBindingFacts({
                    accountId: input.accountId,
                    source: source.ref,
                    target: target.ref,
                    sourceContractId: source.id,
                    targetContractId: target.id,
                    candidateReleaseVersion: targetReleaseVersion,
                }),
                ...(input.targetReleaseLessDeclaration ? {
                    candidateArtifactDigest: input.targetReleaseLessDeclaration.manifestDigestSha256,
                } : {}),
            },
            _count: { _all: true },
            having: { candidateIdentity: { _count: { equals: liveRowCount } } },
            orderBy: { candidateIdentity: "asc" },
            take: 2,
        });
        if (completeCandidateIdentities.length !== 1) promotionNotReady();
        const selectedCandidateIdentity = completeCandidateIdentities[0]!.candidateIdentity;

        let validatedLiveRows = 0;
        let maximumPromotedRevision = 0;
        let lastRowId: string | null = null;
        for (;;) {
            const liveRows: CandidatePreparationPromotableLiveRow[] = await input.tx.pluginCollectionRow.findMany({
                where: {
                    ...liveRowWhere,
                    ...(lastRowId ? { id: { gt: lastRowId } } : {}),
                },
                orderBy: { id: "asc" },
                take: maximumBatchRows,
                select: {
                    id: true,
                    rowId: true,
                    revision: true,
                    contractId: true,
                    schemaVersion: true,
                    contractDigest: true,
                    contentEnvelope: true,
                },
            });
            if (liveRows.length === 0) break;
            if (liveRows.some((row) => !isExactPersistedRef({ row, materialized: source }))) {
                promotionNotReady();
            }
            const stageBindingWhere = candidateStageBindingFacts({
                accountId: input.accountId,
                source: source.ref,
                target: target.ref,
                sourceContractId: source.id,
                targetContractId: target.id,
                candidateReleaseVersion: targetReleaseVersion,
                candidateIdentity: selectedCandidateIdentity,
            });
            const stages: CandidatePreparationPromotionStageRow[] = [];
            for (const rowIdChunk of portableQueryChunks({ values: liveRows.map((row) => row.id), bindingsPerValue: 1, fixedBindings: 10 })) {
                stages.push(...await input.tx.pluginCollectionCandidatePreparationStage.findMany({
                    where: {
                        ...stageBindingWhere,
                        sourceRowDbId: { in: [...rowIdChunk] },
                    },
                    select: {
                        rowId: true,
                        candidateIdentity: true,
                        candidateArtifactDigest: true,
                        sourceRowDbId: true,
                        sourceRevision: true,
                        targetContentEnvelope: true,
                        targetProjection: true,
                    },
                }));
            }
            const promotionRows = buildCandidatePromotionRows({
                accountId: input.accountId,
                source,
                target,
                targetReleaseVersion,
                selectedCandidateIdentity,
                encryptionMode: fence.account.currentness.encryptionMode,
                liveRows,
                stages,
            });
            if (!areAccountScopedWritesAllowedForFence(input.tx, input.accountId, fence,
                promotionRows.flatMap(row => readPluginCollectionAccountScopedWrites(row.contentEnvelope)))) {
                promotionNotReady();
            }
            try {
                prepareCandidatePromotionMaterializedRows({
                    contract: target.contract,
                    rows: promotionRows,
                });
                await preparePluginCollectionRelationReplacementInTx({
                    tx: input.tx,
                    accountId: input.accountId,
                    contract: target.contract,
                    changes: promotionRows.map((row) => ({
                        rowDbId: row.id,
                        rowId: row.rowId,
                        revision: advancePluginCollectionRevision(row.expectedRevision),
                        projection: row.projection,
                    })),
                    maximumBatchRows,
                    authentication: undefined,
                    candidatePromotion: true,
                });
            } catch (error) {
                if (error instanceof PluginCollectionMutationOperationError) {
                    promotionNotReady();
                }
                throw error;
            }
            validatedLiveRows += liveRows.length;
            for (const row of liveRows) {
                maximumPromotedRevision = Math.max(
                    maximumPromotedRevision,
                    advancePluginCollectionRevision(row.revision),
                );
            }
            lastRowId = liveRows[liveRows.length - 1]!.id;
        }
        if (validatedLiveRows !== liveRowCount) promotionNotReady();
        let derived: ResolvedWritableCollection;
        try {
            derived = await preparePluginCollectionDerivedStateForPromotionInTx({
                tx: input.tx,
                accountId: input.accountId,
                encryptionMode: fence.account.currentness.encryptionMode,
                contractId: target.id,
                contract: target.contract,
            });
        } catch (error) {
            if (error instanceof PluginCollectionMutationOperationError) {
                promotionNotReady();
            }
            throw error;
        }
        await retirePluginCollectionRelationsForSourceCollectionInTx({
            tx: input.tx,
            accountId: input.accountId,
            pluginId: input.pluginId,
            collectionId: targetRef.collectionId,
        });
        let promotedLiveRows = 0;
        lastRowId = null;
        for (;;) {
            const liveRows: CandidatePreparationPromotableLiveRow[] = await input.tx.pluginCollectionRow.findMany({
                where: {
                    ...liveRowWhere,
                    contractId: source.id,
                    schemaVersion: source.ref.schemaVersion,
                    contractDigest: source.ref.contractDigest,
                    ...(lastRowId ? { id: { gt: lastRowId } } : {}),
                },
                orderBy: { id: "asc" },
                take: maximumBatchRows,
                select: {
                    id: true,
                    rowId: true,
                    revision: true,
                    contractId: true,
                    schemaVersion: true,
                    contractDigest: true,
                    contentEnvelope: true,
                },
            });
            if (liveRows.length === 0) break;
            const stageBindingWhere = candidateStageBindingFacts({
                accountId: input.accountId,
                source: source.ref,
                target: target.ref,
                sourceContractId: source.id,
                targetContractId: target.id,
                candidateReleaseVersion: targetReleaseVersion,
                candidateIdentity: selectedCandidateIdentity,
            });
            const stages: CandidatePreparationPromotionStageRow[] = [];
            for (const rowIdChunk of portableQueryChunks({ values: liveRows.map((row) => row.id), bindingsPerValue: 1, fixedBindings: 10 })) {
                stages.push(...await input.tx.pluginCollectionCandidatePreparationStage.findMany({
                    where: {
                        ...stageBindingWhere,
                        sourceRowDbId: { in: [...rowIdChunk] },
                    },
                    select: {
                        rowId: true,
                        candidateIdentity: true,
                        candidateArtifactDigest: true,
                        sourceRowDbId: true,
                        sourceRevision: true,
                        targetContentEnvelope: true,
                        targetProjection: true,
                    },
                }));
            }
            const promotionRows = buildCandidatePromotionRows({
                accountId: input.accountId,
                source,
                target,
                targetReleaseVersion,
                selectedCandidateIdentity,
                encryptionMode: fence.account.currentness.encryptionMode,
                liveRows,
                stages,
            });
            let applied: boolean;
            try {
                const preparedRows = prepareCandidatePromotionMaterializedRows({
                    contract: target.contract,
                    rows: promotionRows,
                });
                // The preflight already admitted these exact stage/source
                // revisions under this transaction's serializing Account lock.
                const preparedRelations = derivePluginCollectionRelationReplacement({
                    contract: target.contract,
                    changes: promotionRows.map((row) => ({
                        rowDbId: row.id,
                        rowId: row.rowId,
                        revision: advancePluginCollectionRevision(row.expectedRevision),
                        projection: row.projection,
                    })),
                });
                applied = await materializeCandidatePromotionSetwiseInTx({
                    tx: input.tx,
                    accountId: input.accountId,
                    source: {
                        contractId: source.id,
                        schemaVersion: source.ref.schemaVersion,
                        contractDigest: source.ref.contractDigest,
                    },
                    target: {
                        contractId: target.id,
                        schemaVersion: target.ref.schemaVersion,
                        contractDigest: target.ref.contractDigest,
                    },
                    resolved: derived,
                    rows: preparedRows,
                    relations: preparedRelations,
                    maximumBatchRows,
                    finalizeDerivedState: false,
                });
            } catch (error) {
                if (error instanceof PluginCollectionMutationOperationError) {
                    promotionNotReady();
                }
                throw error;
            }
            if (!applied) promotionNotReady();
            await publishCollectionSharingRowsChangedInTx(input.tx, { accountId: input.accountId,
                pluginId: target.ref.pluginId, collectionId: target.ref.collectionId, rowIds: liveRows.map(row => row.rowId) });
            await retirePluginCollectionCandidatePreparationStagesTx({
                tx: input.tx,
                accountId: input.accountId,
                sourceRowDbIds: liveRows.map((row) => row.id),
            });
            promotedLiveRows += liveRows.length;
            lastRowId = liveRows[liveRows.length - 1]!.id;
        }
        if (promotedLiveRows !== liveRowCount) promotionNotReady();
        promoted = true;
        try {
            await assertNoActiveUniqueCollectionRelationDuplicatesInTx({
                tx: input.tx,
                accountId: input.accountId,
                contract: target.contract,
            });
            await finalizePluginCollectionDerivedStateForPromotionInTx({
                tx: input.tx,
                accountId: input.accountId,
                resolved: derived,
            });
        } catch (error) {
            if (error instanceof PluginCollectionMutationOperationError) {
                promotionNotReady();
            }
            throw error;
        }
        const finalTargetRows = await input.tx.pluginCollectionRow.aggregate({
            where: {
                ...liveRowWhere,
                contractId: target.id,
                schemaVersion: target.ref.schemaVersion,
                contractDigest: target.ref.contractDigest,
            },
            _count: { _all: true },
            _max: { revision: true },
        });
        const finalRevision = finalTargetRows._max.revision;
        if (
            finalTargetRows._count._all !== liveRowCount
            || finalRevision === null
            || finalRevision !== maximumPromotedRevision
        ) {
            promotionNotReady();
        }
        const change = {
            pluginId: target.ref.pluginId,
            collectionId: target.ref.collectionId,
            contractDigest: target.ref.contractDigest,
            revision: finalRevision,
        };
        const key = `${change.pluginId}\u0000${change.collectionId}`;
        const existing = changesByCollection.get(key);
        if (
            !existing
            || change.revision > existing.revision
            || (
                change.revision === existing.revision
                && change.contractDigest > existing.contractDigest
            )
        ) {
            changesByCollection.set(key, change);
        }
    }

    for (const change of [...changesByCollection.values()].sort((left, right) => (
        left.pluginId.localeCompare(right.pluginId)
        || left.collectionId.localeCompare(right.collectionId)
    ))) {
        const hint = {
            pluginDomain: "dataCollection" as const,
            pluginId: change.pluginId,
            collectionId: change.collectionId,
            contractDigest: change.contractDigest,
            revision: change.revision,
            full: true as const,
        };
        await markAccountChanged(input.tx, {
            accountId: input.accountId,
            kind: "pluginDomain",
            entityId: buildPluginDomainAccountChangeEntityId(hint),
            hint,
        });
    }
    return { contracts, promoted };
}

function shouldInspectStagedWritePolicy(binding: ResolvedCandidatePreparationBinding): boolean {
    return binding.encryptionMode === "e2ee" && binding.fence.account.accountScopedWriteV2At !== null;
}

function stagedWriteStillAdmitted(
    tx: Tx,
    accountId: string,
    binding: ResolvedCandidatePreparationBinding,
    stage: Readonly<{ targetContentEnvelope?: unknown }>,
): boolean {
    if (!shouldInspectStagedWritePolicy(binding)) return true;
    const parsed = PluginCollectionContentEnvelopeV1Schema.safeParse(stage.targetContentEnvelope);
    return parsed.success && areAccountScopedWritesAllowedForFence(tx, accountId, binding.fence,
        readPluginCollectionAccountScopedWrites(parsed.data));
}

/** Source pages expose which exact revisions still have an admissible prepared target. */
export async function pagePluginCollectionCandidatePreparationSource(input: Readonly<{
    accountId: string;
    request: unknown;
}>): Promise<PluginCollectionCandidatePreparationSourcePageResultV1> {
    const request = PluginCollectionCandidatePreparationSourcePageRequestV1Schema.parse(input.request);
    return await inTx(async (tx) => {
        const resolved = await resolveCandidatePreparationBindingInTx({
            tx,
            accountId: input.accountId,
            binding: request.binding,
            intent: "content",
        });
        const fingerprint = candidatePreparationCursorFingerprint({
            accountId: input.accountId,
            binding: request.binding,
        });
        const afterId = request.cursor
            ? decodeSourcePageCursor({ cursor: request.cursor, fingerprint })
            : undefined;
        const rows: CandidatePreparationSourcePageRow[] = await tx.pluginCollectionRow.findMany({
            where: {
                accountId: input.accountId,
                pluginId: resolved.source.ref.pluginId,
                collectionId: resolved.source.ref.collectionId,
                contractId: resolved.source.id,
                schemaVersion: resolved.source.ref.schemaVersion,
                contractDigest: resolved.source.ref.contractDigest,
                deletedAt: null,
                ...(afterId ? { id: { gt: afterId } } : {}),
            },
            orderBy: { id: "asc" },
            take: request.limit + 1,
            select: {
                id: true,
                rowId: true,
                revision: true,
                contentEnvelope: true,
                projections: {
                    select: { fieldId: true, typedEncodedValue: true },
                    orderBy: { fieldId: "asc" },
                },
            },
        });
        if (rows.length > 0) {
            assertCandidatePreparationMigrationAvailable({
                source: resolved.source,
                target: resolved.target,
            });
        }
        const pageRows = rows.slice(0, request.limit);
        const stages: CandidatePreparationStageRevisionRow[] = [];
        if (pageRows.length > 0) {
            const pageStageBinding = candidateStageBindingFacts({
                accountId: input.accountId,
                source: resolved.source.ref,
                target: resolved.target.ref,
                sourceContractId: resolved.source.id,
                targetContractId: resolved.target.id,
                candidateIdentity: resolved.candidateIdentity,
                candidateReleaseVersion: request.binding.candidate.releaseVersion,
                candidateArtifactDigest: request.binding.candidate.artifactDigest,
            });
            for (const rowIdChunk of portableQueryChunks({ values: pageRows.map((row) => row.id), bindingsPerValue: 1, fixedBindings: 11 })) {
                stages.push(...await tx.pluginCollectionCandidatePreparationStage.findMany({
                    where: {
                        ...pageStageBinding,
                        sourceRowDbId: { in: [...rowIdChunk] },
                    },
                    select: { sourceRowDbId: true, sourceRevision: true,
                        ...(shouldInspectStagedWritePolicy(resolved) ? { targetContentEnvelope: true } : {}) },
                }));
            }
        }
        const stagedRevisionBySourceRowId = new Map(
            stages.filter(stage => stagedWriteStillAdmitted(tx, input.accountId, resolved, stage))
                .map(stage => [stage.sourceRowDbId, stage.sourceRevision]),
        );
        const recipientKeys = await readCollectionRecipientKeysInTx(tx, { ownerAccountId: input.accountId, actorAccountId: input.accountId,
            pluginId: resolved.source.ref.pluginId, collectionId: resolved.source.ref.collectionId, rowIds: pageRows.map(row => row.rowId) });
        const response = {
            rows: pageRows.map((row) => {
                const validated = readValidatedSourceRow({
                    source: resolved.source,
                    encryptionMode: resolved.encryptionMode,
                    row,
                });
                return {
                    rowId: row.rowId,
                    revision: row.revision,
                    content: validated.content,
                    ...(recipientKeys.has(row.rowId) ? { encryptedDataKey: recipientKeys.get(row.rowId)! } : {}),
                    projection: validated.projection,
                    alreadyStaged: stagedRevisionBySourceRowId.get(row.id) === row.revision,
                };
            }),
            ...(rows.length > request.limit && pageRows.length > 0
                ? {
                    nextCursor: encodeSourcePageCursor({
                        fingerprint,
                        lastRowDbId: pageRows[pageRows.length - 1]!.id,
                    }),
                }
                : {}),
        };
        return PluginCollectionCandidatePreparationSourcePageResultV1Schema.parse(response);
    });
}

/** The first admissible target for one exact source revision wins. */
export async function stagePluginCollectionCandidatePreparation(input: Readonly<{
    accountId: string;
    request: unknown;
}>): Promise<PluginCollectionCandidatePreparationStageResultV1> {
    const request = PluginCollectionCandidatePreparationStageRequestV1Schema.parse(input.request);
    const deployment = readPluginsFeatureEnv(process.env).collectionLimits;
    const encodedBytes = measurePluginCollectionCandidatePreparationStageRequestEncodedBytesV1(request);
    return await inTx(async (tx) => {
        const resolved = await resolveCandidatePreparationBindingInTx({
            tx,
            accountId: input.accountId,
            binding: request.binding,
            intent: "serializing",
        });
        const batchIncompatibility = findPluginCollectionBatchQuotaIncompatibility({
            deployment,
            operationCount: request.items.length,
            encodedBytes,
        });
        if (batchIncompatibility) {
            throw new PluginCollectionCandidatePreparationOperationError(
                "collection_quota_incompatible",
                batchIncompatibility,
            );
        }

        const uniqueSourceRowIds = [...new Set(request.items.map((item) => item.source.rowId))];
        const sourceRows: CandidatePreparationSourceRevisionRow[] = [];
        for (const chunk of portableQueryChunks({ values: uniqueSourceRowIds, bindingsPerValue: 1, fixedBindings: 8 })) {
            sourceRows.push(...await tx.pluginCollectionRow.findMany({
                where: {
                    accountId: input.accountId,
                    pluginId: resolved.source.ref.pluginId,
                    collectionId: resolved.source.ref.collectionId,
                    contractId: resolved.source.id,
                    schemaVersion: resolved.source.ref.schemaVersion,
                    contractDigest: resolved.source.ref.contractDigest,
                    rowId: { in: [...chunk] },
                    deletedAt: null,
                },
                select: { id: true, rowId: true, revision: true, contentEnvelope: true },
            }));
        }
        const sourceByRowId = new Map(sourceRows.map((row) => [row.rowId, row]));
        const prepared = request.items.map((item, index) => {
            const currentSource = sourceByRowId.get(item.source.rowId);
            const target = validateCandidateTarget({
                target: resolved.target,
                encryptionMode: resolved.encryptionMode,
                rowId: item.source.rowId,
                content: item.target.content,
                projection: item.target.projection,
            });
            if (currentSource?.revision === item.source.revision) assertCandidateResourceLayout(currentSource.contentEnvelope, target.content);
            return {
                index,
                sourceRow: currentSource?.revision === item.source.revision ? currentSource : undefined,
                sourceRevision: item.source.revision,
                rowId: item.source.rowId,
                target,
                targetContentEnvelope: toPrismaJson(target.content),
                targetProjection: toPrismaJson(target.projection),
            };
        });
        if (!prepared.some((item) => item.sourceRow)) {
            return PluginCollectionCandidatePreparationStageResultV1Schema.parse({
                results: prepared.map(() => ({ status: "sourceChanged" as const })),
            });
        }
        assertCandidatePreparationMigrationAvailable({
            source: resolved.source,
            target: resolved.target,
        });

        const stages: CandidatePreparationStageBindingRecord[] = [];
        for (const chunk of portableQueryChunks({ values: sourceRows.map(row => row.id), bindingsPerValue: 1, fixedBindings: 4 })) {
            stages.push(...await tx.pluginCollectionCandidatePreparationStage.findMany({
                where: { accountId: input.accountId, candidateIdentity: resolved.candidateIdentity,
                    targetContractId: resolved.target.id, sourceRowDbId: { in: [...chunk] } },
                select: { id: true, accountId: true, pluginId: true, collectionId: true, rowId: true,
                    candidateIdentity: true, sourceRowDbId: true, sourceContractId: true, sourceSchemaVersion: true,
                    sourceContractDigest: true, sourceRevision: true, targetContractId: true, targetSchemaVersion: true,
                    targetContractDigest: true, candidateReleaseVersion: true, candidateArtifactDigest: true,
                    ...(shouldInspectStagedWritePolicy(resolved) ? { targetContentEnvelope: true } : {}) },
            }));
        }
        const existingBySourceRowDbId = new Map<string, CandidatePreparationStageBindingRecord>();
        for (const stage of stages) {
            if (
                stage.candidateIdentity === resolved.candidateIdentity
                && stage.targetContractId === resolved.target.id
            ) {
                existingBySourceRowDbId.set(stage.sourceRowDbId, stage);
            }
        }
        const results: Array<CandidatePreparationStageItemResult | undefined> = new Array(request.items.length);
        const prospective: CandidatePreparationProspectiveStage[] = [];
        const admittedSourceRowDbIds = new Set<string>();
        const staleSourceRowDbIds: string[] = [];
        for (const item of prepared) {
            if (!item.sourceRow) {
                results[item.index] = { status: "sourceChanged" };
                continue;
            }
            if (!areAccountScopedWritesAllowedForFence(tx, input.accountId, resolved.fence,
                readPluginCollectionAccountScopedWrites(item.target.content))) {
                throw new PluginCollectionCandidatePreparationOperationError(
                    "collection_candidate_preparation_content_mode_mismatch",
                );
            }
            const existing = existingBySourceRowDbId.get(item.sourceRow.id);
            if (existing) {
                if (!stageMatchesExactBinding({
                    stage: existing,
                    accountId: input.accountId,
                    resolved,
                    binding: request.binding,
                    sourceRowDbId: item.sourceRow.id,
                    sourceRevision: item.sourceRevision,
                })) {
                    throw new PluginCollectionCandidatePreparationOperationError(
                        "collection_candidate_preparation_invalid",
                    );
                }
                if (stagedWriteStillAdmitted(tx, input.accountId, resolved, existing)) {
                    results[item.index] = { status: "staged" };
                    continue;
                }
                staleSourceRowDbIds.push(item.sourceRow.id);
            }
            if (admittedSourceRowDbIds.has(item.sourceRow.id)) {
                results[item.index] = { status: "staged" };
                continue;
            }
            admittedSourceRowDbIds.add(item.sourceRow.id);
            prospective.push({
                index: item.index,
                sourceRowDbId: item.sourceRow.id,
                sourceRevision: item.sourceRevision,
                rowId: item.rowId,
                target: resolved.target,
                content: item.target.content,
                projection: item.target.projection,
                targetContentEnvelope: item.targetContentEnvelope,
                targetProjection: item.targetProjection,
            });
        }

        if (prospective.length > 0) {
            if (staleSourceRowDbIds.length > 0) {
                await retirePluginCollectionCandidatePreparationStagesTx({
                    tx, accountId: input.accountId, candidateIdentity: resolved.candidateIdentity,
                    sourceRowDbIds: staleSourceRowDbIds,
                });
            }
            await assertCandidateStageBatchQuotaInTx({
                tx,
                accountId: input.accountId,
                deployment,
                prospective,
                candidateIdentity: resolved.candidateIdentity,
            });
            // The serializing Account fence precedes both the exact identity
            // read and this write. Conforming stage producers cannot race here;
            // a uniqueness failure aborts the same all-or-nothing transaction.
            await tx.pluginCollectionCandidatePreparationStage.createMany({
                data: prospective.map(stage => ({
                    accountId: input.accountId,
                    pluginId: resolved.source.ref.pluginId,
                    collectionId: resolved.source.ref.collectionId,
                    rowId: stage.rowId,
                    candidateIdentity: resolved.candidateIdentity,
                    sourceRowDbId: stage.sourceRowDbId,
                    sourceContractId: resolved.source.id,
                    sourceSchemaVersion: resolved.source.ref.schemaVersion,
                    sourceContractDigest: resolved.source.ref.contractDigest,
                    sourceRevision: stage.sourceRevision,
                    targetContractId: resolved.target.id,
                    targetSchemaVersion: resolved.target.ref.schemaVersion,
                    targetContractDigest: resolved.target.ref.contractDigest,
                    candidateReleaseVersion: request.binding.candidate.releaseVersion,
                    candidateArtifactDigest: request.binding.candidate.artifactDigest,
                    targetContentEnvelope: stage.targetContentEnvelope,
                    targetProjection: stage.targetProjection,
                })),
            });
            for (const stage of prospective) {
                results[stage.index] = { status: "staged" };
            }
        }
        return PluginCollectionCandidatePreparationStageResultV1Schema.parse({
            results: results.map((result) => {
                if (!result) {
                    throw new Error("Candidate stage batch result was not resolved.");
                }
                return result;
            }),
        });
    });
}

/** Exact binding retirement remains available after its release has disappeared. */
export async function retirePluginCollectionCandidatePreparation(input: Readonly<{
    accountId: string;
    request: unknown;
}>): Promise<PluginCollectionCandidatePreparationRetireResultV1> {
    const request = PluginCollectionCandidatePreparationRetireRequestV1Schema.parse(input.request);
    const candidateIdentity = candidatePreparationBindingIdentity({
        accountId: input.accountId,
        binding: request.binding,
    });
    await inTx(async (tx) => {
        await tx.pluginCollectionCandidatePreparationStage.deleteMany({
            where: {
                ...candidateStageBindingFacts({
                    accountId: input.accountId,
                    source: request.binding.source,
                    target: request.binding.target,
                    candidateIdentity,
                    candidateReleaseVersion: request.binding.candidate.releaseVersion,
                    candidateArtifactDigest: request.binding.candidate.artifactDigest,
                }),
            },
        });
    });
    return PluginCollectionCandidatePreparationRetireResultV1Schema.parse({ status: "retired" });
}
