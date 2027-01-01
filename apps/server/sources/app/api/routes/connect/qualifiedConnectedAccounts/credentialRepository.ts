import { type ConnectedAccountDirectExportProjectionV1, ConnectedAccountDirectExportProjectionV1Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { parseConnectedAccountConfigurationRecordContent } from '@happier-dev/cli-common/connectedAccounts';
import { BrokerConnectedAccountCredentialV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { readHostedBrokerCredentialRefreshModes } from '@happier-dev/protocol/broker/hostedBrokerPluginDeclarations.generated';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { randomBytes } from "node:crypto";
import { humanizeConnectedServiceIdentity, resolveConnectedAccountPrimaryNameV1 } from '@happier-dev/protocol/connect/connectedServiceProfilePreferences';

import type { Prisma } from "@prisma/client";
import { type ManagedResourceDependencyV1, type ManagedResourceDispositionV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import type { ConnectedAccountDirectExportContractV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { ConnectedServiceCredentialHealthV1Schema, type ConnectedServiceCredentialHealthV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { StoredJsonContentEnvelopeSchema, isStoredJsonContentEnvelopeModeCompatible, type StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { QualifiedConnectedAccountConfigurationTargetV4Schema, QualifiedConnectedAccountCredentialMetadataV4Schema, QualifiedConnectedAccountServiceRefSchema, QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { QualifiedConnectedAccountRefSchema, sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { PluginContributionLocalIdSchema } from '@happier-dev/protocol/plugins/contribution-identity';
import { type QualifiedConnectedAccountConfigurationPatchV4, type QualifiedConnectedAccountConfigurationSnapshotV4, type QualifiedConnectedAccountConfigurationTargetV4, type QualifiedConnectedAccountCredentialMetadataV4, type QualifiedConnectedAccountCredentialSnapshotV4, type QualifiedConnectedAccountServiceRef, type QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { acceptsManagedResourceDispositions, readManagedResourceDependenciesInTx } from '@/app/machines/managed/managedRead';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import {
    areAccountScopedWritesAllowedForFencedRow,
    readAccountScopedTargetWritesRejectionInTx,
    readAccountScopedWritePolicyRejectionInTx,
    readAccountScopedWritesRejectionInTx,
    type AccountScopedWrite,
    type AccountScopedWritePolicyChanged,
} from '@/app/encryption/accountScopedWritePolicy';
import type { AccountScopedResealCompletionRequest } from '@happier-dev/protocol/account/encryptionMode';
import type { ReadyAccountEncryptionTransitionFence } from '@/app/encryption/accountEncryptionTransition';
import { acquireAccountCredentialSourceTeamAdmissionInTx, type AccountCredentialSourceChange } from '@/app/teams/teamChanges';
import { db } from "@/storage/db";
import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { SavedSecretResourceTransactionAbort, updateSavedSecretResourceInTx, validateSavedSecretResourceReferencesInTx, withdrawHomeCloudCredentialCopiesInTx, type UpdateSavedSecretResourceInput } from '@/app/account/savedSecrets/savedSecretResourceService';
import { withdrawSessionConnectedAccountLoanInTx } from '@/app/session/secretGrants/sessionSecretGrants';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import {
    decodeAccountContentFromAtRestStorage,
    encodeAccountContentForAtRestStorage,
} from "../accountContentAtRestStorage";
import { recordConnectedServiceAccountProfileChange } from "../connectedServicesAccountProfileChange";
import { clearQualifiedUsageOwnershipRefusal } from "./usageOwnershipRefusal";
import {
    createConnectedServiceCredentialRevision,
} from "../credentials/credentialRevision";
import {
    parseQualifiedConnectedServiceCredentialStoredMetadataV4,
    type QualifiedConnectedServiceCredentialStoredMetadataV4,
    withCredentialHealth,
    withQualifiedConnectedServiceCredentialHealth,
} from "../credentialHealthMetadata";
import {
    isConnectedServiceCredentialMetadataV2,
    normalizeConnectedServiceCredentialMetadataV2,
} from "../connectedServicesV2/credentialMetadataV2";
import {
    isConnectedServiceCredentialMetadataV3,
    normalizeConnectedServiceCredentialMetadataV3,
} from "../connectedServicesV3/credentialMetadataV3";
import {
    createServiceAccountTokenIdentityFields,
    createQualifiedConnectedAccountIdentityDigest,
    createQualifiedConnectedAccountServiceDigest,
    assertQualifiedConnectedAccountLegacyIdentityMatches,
    classifyQualifiedConnectedAccountLegacyAuthenticationMode,
    parseStoredQualifiedConnectedAccountRef,
    projectQualifiedConnectedAccountPublicAuthenticationModeId,
    resolveLegacyServiceAccountTokenIdentityFields,
    resolveQualifiedConnectedAccountLegacyIdentity,
} from "./identity";
import {
    doesQualifiedConnectedAccountPreparedCreateWinnerMatch,
    type QualifiedConnectedAccountPreparedCreate,
} from "./credentialPreparedWrite";
import {
    resolveQualifiedConnectedAccountStoredMetadata,
    decodeLegacyQualifiedConnectedAccountCredentialEnvelope,
} from "./credentialStoredMetadataAdapter";
import {
    settleQualifiedConnectedAccountCredentialMetadata,
} from "./credentialMetadataSettlement";
import { encodeQualifiedGroupActiveMemberData } from "./groupRepository";
import {
    clearQualifiedConnectedAccountUsageForAccountInTx,
} from "./usageRepository";

export type QualifiedConnectedServiceCredentialMutationResult =
    | AccountScopedWritePolicyChanged
    | Readonly<{ status: "broker_operation_unavailable" }>
    | Readonly<{
        status: "written";
        credentialRevision: string;
        configurationRevision: string | null;
        signedIn?: true;
        /** Whether the source identity Team resolution reads changed beyond the credential revision. */
        sourceChange: AccountCredentialSourceChange;
    }>
    | Readonly<{
        status: "superseded";
        reason:
            | "credential_revision_mismatch"
            | "configuration_revision_mismatch"
            | "refresh_lease_lost"
            | "concurrent_mutation";
        credentialRevision: string | null;
        configurationRevision: string | null;
    }>
    | Readonly<{ status: "provider_identity_mismatch" }>
    | Readonly<{ status: "authentication_mode_mismatch" }>
    | Readonly<{ status: "revision_required" }>
    | Readonly<{ status: "storage_mode_mismatch" }>
    /** The row's key is held by Saved Secret records; a write may not replace or inline beside them. */
    | Readonly<{ status: "saved_secret_held" }>
    | Readonly<{ status: "saved_secret_reference_invalid" }>;

export type QualifiedConnectedAccountConfigurationMutationResult =
    | Readonly<{
        status: "written";
        credentialRevision: string;
        configurationRevision: string;
    }>
    | Readonly<{
        status: "superseded";
        reason:
            | "credential_revision_mismatch"
            | "configuration_revision_mismatch"
            | "concurrent_mutation";
        credentialRevision: string;
        configurationRevision: string | null;
    }>
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "revision_required" }>
    | Readonly<{ status: "storage_mode_mismatch" }>
    | Readonly<{ status: "broker_operation_unavailable" }>;

export type QualifiedConnectedServiceCredentialHealthMutationResult =
    | Readonly<{
        status: "written";
        credentialRevision: string;
        configurationRevision: string | null;
    }>
    | Readonly<{
        status: "superseded";
        reason:
            | "credential_revision_mismatch"
            | "configuration_revision_mismatch"
            | "concurrent_mutation";
        credentialRevision: string | null;
        configurationRevision: string | null;
    }>
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "unsupported_format" }>
    | Readonly<{ status: "revision_required" }>
    | Readonly<{ status: "storage_mode_mismatch" }>;

export type QualifiedConnectedServiceCredentialDeleteResult =
    | Readonly<{ status: "ready" }>
    | Readonly<{ status: "deleted" }>
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "referenced" }>
    | Readonly<{ status: "managed_resources_review_required"; resources: readonly ManagedResourceDependencyV1[] }>
    | Readonly<{ status: "revision_required" }>
    | Readonly<{ status: "storage_mode_mismatch" }>
    | Readonly<{
        status: "superseded";
        credentialRevision: string | null;
        configurationRevision: string | null;
    }>;

type QualifiedConnectedServiceCredentialDeleteStorageResult = Exclude<
    QualifiedConnectedServiceCredentialDeleteResult,
    { status: "ready" }
>;

export type QualifiedConnectedAccountsAccountCleanupResult = Readonly<{
    deletedCredentialCount: number;
    deletedUsageSourceCount: number;
    deletedUsageRecordCount: number;
    reconciledGroupCount: number;
}>;

class QualifiedCredentialGroupCasConflictError extends Error {
    constructor() {
        super("Qualified Connected Account credential group CAS lost");
        this.name = "QualifiedCredentialGroupCasConflictError";
    }
}

/**
 * Clears every Connected Account credential and usage/quota record for one
 * Happier account while retaining its group definitions as empty groups.
 * Membership removal advances structural group generation once; runtime-state
 * revision is preserved because credential cleanup does not mutate runtime
 * member state.
 *
 * The caller must already hold this account's write lock by updating its Account
 * row in the same transaction. Qualified structural writers publish through that
 * row, so this snapshot cannot race an independently committed membership change.
 */
type QualifiedAuthGroupActiveData = ReturnType<typeof encodeQualifiedGroupActiveMemberData>;
type QualifiedAuthGroupCasUpdate = Readonly<{
    id: string;
    generation: number;
    runtimeStateRevision: number;
    activeData?: QualifiedAuthGroupActiveData;
}>;

async function applyQualifiedAuthGroupCasUpdatesInTx(
    tx: Tx,
    input: Readonly<{
        accountId?: string;
        updates: readonly QualifiedAuthGroupCasUpdate[];
    }>,
): Promise<void> {
    if (input.updates.length === 0) return;
    if (input.updates.length === 1 || typeof (tx as Partial<Pick<Tx, "$executeRaw">>).$executeRaw !== "function") {
        for (const item of input.updates) {
            const updated = await tx.connectedServiceAuthGroup.updateMany({
                where: {
                    id: item.id,
                    ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
                    generation: item.generation,
                    runtimeStateRevision: item.runtimeStateRevision,
                },
                data: {
                    generation: { increment: 1 },
                    ...(item.activeData ?? {}),
                },
            });
            if (updated.count !== 1) {
                throw new QualifiedCredentialGroupCasConflictError();
            }
        }
        return;
    }
    const { sql, identifier } = storageSql();
    const table = identifier("ConnectedServiceAuthGroup");
    const idCol = identifier("id");
    const accountIdCol = identifier("accountId");
    const generationCol = identifier("generation");
    const runtimeStateRevisionCol = identifier("runtimeStateRevision");
    const activeConnectedAccountIdCol = identifier("active_connected_account_id");
    const activeTeamCredentialMemberKeyCol = identifier("active_team_credential_member_key");
    const activeProfileIdCol = identifier("activeProfileId");
    const stateJsonCol = identifier("stateJson");
    const updatedAtCol = identifier("updatedAt");
    const now = new Date();
    // Up to 4 nullable string CASE columns (2 binds/row each) + 3 WHERE CAS binds/row = 11 binds/row.
    for (const chunk of portableQueryChunks({ values: input.updates, bindingsPerValue: 11, fixedBindings: 3 })) {
        const setClauses = [
            sql.sql`${generationCol} = ${generationCol} + 1`,
            sql.sql`${updatedAtCol} = ${now}`,
        ];
        const appendNullableStringColumn = (
            col: ReturnType<typeof identifier>,
            pick: (data: QualifiedAuthGroupActiveData) => string | null,
        ) => {
            const changed = chunk.filter((item) => item.activeData !== undefined);
            if (changed.length === 0) return;
            const hasNonNull = changed.some((item) => pick(item.activeData!) !== null);
            if (!hasNonNull && changed.length === chunk.length) {
                setClauses.push(sql.sql`${col} = NULL`);
                return;
            }
            const cases = sql.join(
                changed.map((item) => {
                    const value = pick(item.activeData!);
                    return value === null
                        ? sql.sql`WHEN ${item.id} THEN NULL`
                        : sql.sql`WHEN ${item.id} THEN ${value}`;
                }),
                " ",
            );
            setClauses.push(sql.sql`${col} = CASE ${idCol} ${cases} ELSE ${col} END`);
        };
        appendNullableStringColumn(activeConnectedAccountIdCol, (data) => data.activeConnectedAccountId);
        appendNullableStringColumn(activeTeamCredentialMemberKeyCol, (data) => data.activeTeamCredentialMemberKey);
        appendNullableStringColumn(activeProfileIdCol, (data) => data.activeProfileId);
        appendNullableStringColumn(stateJsonCol, (data) => data.stateJson);

        const predicates = sql.join(
            chunk.map(
                (item) =>
                    sql.sql`(${idCol} = ${item.id} AND ${generationCol} = ${item.generation} AND ${runtimeStateRevisionCol} = ${item.runtimeStateRevision})`,
            ),
            " OR ",
        );
        const whereClause = input.accountId !== undefined
            ? sql.sql`${accountIdCol} = ${input.accountId} AND (${predicates})`
            : sql.sql`(${predicates})`;
        const affected = await tx.$executeRaw(sql.sql`
            UPDATE ${table}
            SET ${sql.join(setClauses, ", ")}
            WHERE ${whereClause}
        `);
        if (affected !== chunk.length) {
            throw new QualifiedCredentialGroupCasConflictError();
        }
    }
}

export async function clearQualifiedConnectedAccountsForAccountInTx(
    tx: Tx,
    params: Readonly<{ accountId: string }>,
): Promise<QualifiedConnectedAccountsAccountCleanupResult> {
    const groups = await tx.connectedServiceAuthGroup.findMany({
        where: { accountId: params.accountId },
        select: {
            id: true,
            generation: true,
            runtimeStateRevision: true,
            activeProfileId: true,
            activeConnectedAccountId: true,
            activeTeamCredentialMemberKey: true,
            stateJson: true,
            _count: { select: { members: true } },
        },
    });
    const clearedUsage =
        await clearQualifiedConnectedAccountUsageForAccountInTx(
            tx,
            { accountId: params.accountId },
        );
    const deletedCredentials = await tx.serviceAccountToken.deleteMany({
        where: { accountId: params.accountId },
    });
    await withdrawSessionConnectedAccountLoanInTx(tx, { accountId: params.accountId });
    if (deletedCredentials.count > 0) await withdrawHomeCloudCredentialCopiesInTx(tx, { ownerAccountId: params.accountId });

    await tx.connectedServiceAuthGroupMember.deleteMany({
        where: { accountId: params.accountId, teamCredentialResourceId: { not: null } },
    });

    const groupUpdates: QualifiedAuthGroupCasUpdate[] = [];
    for (const group of groups) {
        const structuralStateChanged =
            group._count.members > 0
            || group.activeTeamCredentialMemberKey !== null
            || group.activeConnectedAccountId !== null
            || group.activeProfileId !== null;
        if (!structuralStateChanged) continue;
        const activeData = encodeQualifiedGroupActiveMemberData({
            currentStateJson: group.stateJson,
            previous: group.activeTeamCredentialMemberKey !== null
                ? { memberKey: group.activeTeamCredentialMemberKey }
                : group.activeConnectedAccountId === null ? null : { connectedAccountId: group.activeConnectedAccountId },
            next: null,
        });
        groupUpdates.push({
            id: group.id,
            generation: group.generation,
            runtimeStateRevision: group.runtimeStateRevision,
            activeData,
        });
    }
    await applyQualifiedAuthGroupCasUpdatesInTx(tx, {
        accountId: params.accountId,
        updates: groupUpdates,
    });
    const reconciledGroupCount = groupUpdates.length;

    return {
        deletedCredentialCount: deletedCredentials.count,
        deletedUsageSourceCount: clearedUsage.deletedSources,
        deletedUsageRecordCount: clearedUsage.deletedRecords,
        reconciledGroupCount,
    };
}

export type QualifiedConnectedServiceRefreshLeaseResult =
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "revision_required" }>
    | Readonly<{
        status: "resolved";
        acquired: boolean;
        leaseUntil: number;
        ownerId: string;
        credentialRevision: string;
    }>;

function isUniqueConstraintError(error: unknown): boolean {
    return typeof error === "object"
        && error !== null
        && "code" in error
        && error.code === "P2002";
}

function createConfigurationRevision(): string {
    return `cscr_${randomBytes(24).toString("base64url")}`;
}

export function isQualifiedConnectedAccountConfigurationRevision(
    value: unknown,
): value is string {
    return typeof value === "string"
        && /^cscr_[A-Za-z0-9_-]{32}$/.test(value);
}

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();

function encodeUtf8(value: string): Uint8Array<ArrayBuffer> {
    const encoded = UTF8_ENCODER.encode(value);
    const buffer = new ArrayBuffer(encoded.byteLength);
    const copy = new Uint8Array(buffer);
    copy.set(encoded);
    return copy;
}

function decodeUtf8(value: Uint8Array): string {
    return UTF8_DECODER.decode(value);
}

/** The Account-mode/envelope agreement rule is owned once, in the protocol package. */
const isEnvelopeModeCompatible = isStoredJsonContentEnvelopeModeCompatible;

type QualifiedConnectedAccountEncryptionModeReadResult =
    | Readonly<{
        status: "resolved";
        accountMode: "plain" | "e2ee";
        accountScopedWriteV2At: Date | null;
    }>
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "storage_mode_mismatch" }>;

async function readEffectiveAccountEncryptionMode(
    tx: Tx,
    accountId: string,
): Promise<QualifiedConnectedAccountEncryptionModeReadResult> {
    const account = await tx.account.findUnique({
        where: { id: accountId },
        select: {
            publicKey: true,
            encryptionMode: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
            accountScopedWriteV2At: true,
        },
    });
    if (!account) return { status: "not_found" };
    const currentness =
        deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status === "inconsistent") {
        return { status: "storage_mode_mismatch" };
    }
    return {
        status: "resolved",
        accountMode: currentness.currentness.encryptionMode,
        accountScopedWriteV2At: account.accountScopedWriteV2At,
    };
}

function buildEnvelopeStorageKeyPath(params: Readonly<{
    accountId: string;
    ref: QualifiedConnectedAccountRef;
    kind: "credential" | "configuration";
}>): string[] {
    return [
        "storage",
        "qualified_connected_account",
        params.kind,
        params.accountId,
        params.ref.service.pluginId,
        params.ref.service.localId,
        params.ref.accountId,
        "v1",
    ];
}

function encodeEnvelopeForStorage(params: Readonly<{
    accountId: string;
    ref: QualifiedConnectedAccountRef;
    kind: "credential" | "configuration";
    accountMode: "plain" | "e2ee";
    content: StoredJsonContentEnvelope;
}>): Uint8Array<ArrayBuffer> {
    return encodeUtf8(encodeAccountContentForAtRestStorage({
        accountMode: params.accountMode,
        keyPath: buildEnvelopeStorageKeyPath(params),
        content: params.content,
    }));
}

function decodeEnvelopeFromStorage(params: Readonly<{
    accountId: string;
    ref: QualifiedConnectedAccountRef;
    kind: "credential" | "configuration";
    bytes: Uint8Array;
}>): StoredJsonContentEnvelope {
    return decodeAccountContentFromAtRestStorage({
        keyPath: buildEnvelopeStorageKeyPath(params),
        value: decodeUtf8(params.bytes),
    });
}

function decodeQualifiedConnectedAccountConfigurationRowContent(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        row: Readonly<{
            configurationRevision: string | null;
            configurationContent: Uint8Array | null;
        }>;
    }>,
): Readonly<{
    configurationRevision: string;
    configurationContent: StoredJsonContentEnvelope;
}> | null {
    const configurationRevision = params.row.configurationRevision;
    const configurationBytes = params.row.configurationContent;
    if ((configurationRevision === null) !== (configurationBytes === null)) {
        throw new Error(
            "Qualified Connected Account configuration sidecar is incomplete",
        );
    }
    if (configurationRevision === null || configurationBytes === null) {
        return null;
    }
    return {
        configurationRevision,
        configurationContent: decodeEnvelopeFromStorage({
            accountId: params.accountId,
            ref: params.ref,
            kind: "configuration",
            bytes: configurationBytes,
        }),
    };
}

function nextUpdatedAt(current: Date): Date {
    return new Date(Math.max(Date.now(), current.getTime() + 1));
}

/**
 * For a write that leaves the account with the provider key its owner gave it: a renewal, its lease, its health. The row
 * still moves on for a concurrent writer, and "was this the key at that time?" stays answerable.
 */
function nextUpdatedAtOfSameKey(current: Date): Date {
    return new Date(current.getTime() + 1);
}

function resolveQualifiedConnectedAccountCredentialRevision(params: Readonly<{
    rowId: string;
    metadata: unknown;
}>): string | null {
    return resolveQualifiedConnectedAccountStoredMetadata(params)
        .credentialRevision;
}

type QualifiedConnectedAccountCredentialRevisionSemantics =
    | Readonly<{
        revisionSemantics: "revisioned";
        credentialRevision: string;
    }>
    | Readonly<{
        revisionSemantics: "legacy_unfenced";
        credentialRevision: null;
    }>;

function projectQualifiedConnectedAccountCredentialRevisionSemantics(
    projection: ReturnType<typeof resolveQualifiedConnectedAccountStoredMetadata>,
): QualifiedConnectedAccountCredentialRevisionSemantics {
    if (
        projection.revisionSemantics === "revisioned"
        && projection.credentialRevision !== null
    ) {
        return {
            revisionSemantics: "revisioned",
            credentialRevision: projection.credentialRevision,
        };
    }
    return {
        revisionSemantics: "legacy_unfenced",
        credentialRevision: null,
    };
}

export type QualifiedCredentialSavedSecretResourceUpdate = Omit<UpdateSavedSecretResourceInput,
    'accountId' | 'authentication' | 'env' | 'accountModeTransition'>;

type QualifiedCredentialMutationCommonParams = Readonly<{
    accountId: string;
    ref: QualifiedConnectedAccountRef;
    authenticationModeId: string;
    content: StoredJsonContentEnvelope;
    metadata: QualifiedConnectedAccountCredentialMetadataV4;
    directExportContract?: ConnectedAccountDirectExportContractV1 | null;
    contributionContractVersion?: string;
    /** Saved Secret resources the sealed content references; omission on an update retains the stored set. */
    savedSecretResourceIds?: readonly string[];
    /** Internal provenance from the promotion transaction only. */
    createdSavedSecretResourceIds?: readonly string[];
    /** Input-only selected-reference proof; the Saved Secret owner admits it at this write. */
    savedSecretRevisions?: readonly Readonly<{ resourceId: string; expectedRevision: number }>[];
    /** Input-only new content for held resources; the Saved Secret owner applies it with this write. */
    savedSecretResourceUpdates?: readonly QualifiedCredentialSavedSecretResourceUpdate[];
    reconnect?: Readonly<{ allowProviderIdentityChange?: boolean }>;
    refreshLeaseOwnerId?: string;
    legacyIdentity?: Readonly<{ serviceId: string; profileId: string }>;
    legacyExpiresAt?: Date | null;
    now?: Date;
}>;

export type QualifiedCredentialCreateMutationParams =
    QualifiedCredentialMutationCommonParams & Readonly<{
        expectedCredentialRevision: null;
        expectedConfigurationRevision?: never;
        expectedLegacyCiphertext?: never;
        initialConfiguration?: Readonly<{
            expectedConfigurationRevision: null;
            replacementContentEnvelope: StoredJsonContentEnvelope;
        }>;
    }>;

export type QualifiedCredentialUpdateMutationParams =
    QualifiedCredentialMutationCommonParams & Readonly<{
        /** Present-person first Allow is the only caller that moves an established sign-in to the Broker. */
        transferToBroker?: true;
        expectedCredentialRevision: string;
        expectedConfigurationRevision: string | null;
        expectedLegacyCiphertext?: never;
        initialConfiguration?: never;
    }>;

type QualifiedCredentialResealMutationParams = QualifiedCredentialMutationCommonParams & Readonly<{
    expectedCredentialRevision: null;
    expectedConfigurationRevision: string | null;
    expectedLegacyCiphertext: string;
    initialConfiguration?: never;
}>;

export type QualifiedCredentialMutationParams =
    | QualifiedCredentialCreateMutationParams
    | QualifiedCredentialUpdateMutationParams
    | QualifiedCredentialResealMutationParams;

export type PreparedQualifiedConnectedServiceCredentialCreate = Readonly<{
    params: QualifiedCredentialCreateMutationParams;
    write: QualifiedConnectedAccountPreparedCreate;
}>;

async function readCurrentByQualifiedRef(
    tx: Tx,
    accountId: string,
    ref: QualifiedConnectedAccountRef,
) {
    const [current] = await readCurrentRowsByQualifiedRefsInTx(tx, [{ accountId, ref }],
        where => tx.serviceAccountToken.findMany({ where }),
    );
    return current ?? null;
}

/**
 * Resolves the opaque stored Connected Account identity without projecting a
 * credential, provider identity, or capability. The record's Account scope
 * is authoritative; deletion and other-Account records are unavailable.
 */
export async function resolveQualifiedConnectedAccountHostReferenceInTx(
    tx: Pick<Tx, "serviceAccountToken">,
    params: Readonly<{ accountId: string; targetId: string }>,
): Promise<Readonly<{ status: "available" }> | Readonly<{ status: "unavailable" }>> {
    const credential = await tx.serviceAccountToken.findFirst({
        where: {
            id: params.targetId,
            accountId: params.accountId,
        },
        select: { id: true },
    });
    return credential
        ? Object.freeze({ status: "available" as const })
        : Object.freeze({ status: "unavailable" as const });
}

/** Set-oriented companion to `resolveQualifiedConnectedAccountHostReferenceInTx`. */
export async function resolveQualifiedConnectedAccountHostReferencesInTx(
    tx: Pick<Tx, "serviceAccountToken">,
    params: Readonly<{ accountId: string; targetIds: readonly string[] }>,
): Promise<ReadonlyMap<string, Readonly<{ status: "available" }> | Readonly<{ status: "unavailable" }>>> {
    const uniqueIds = [...new Set(params.targetIds)];
    const results = new Map<string, Readonly<{ status: "available" }> | Readonly<{ status: "unavailable" }>>();
    if (uniqueIds.length === 0) return results;

    const available = Object.freeze({ status: "available" as const });
    const unavailable = Object.freeze({ status: "unavailable" as const });
    const foundIds = new Set<string>();
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const credentials = await tx.serviceAccountToken.findMany({
            where: {
                id: { in: [...chunk] },
                accountId: params.accountId,
            },
            select: { id: true },
        });
        for (const credential of credentials) foundIds.add(credential.id);
    }
    for (const id of uniqueIds) {
        results.set(id, foundIds.has(id) ? available : unavailable);
    }
    return results;
}

/** Reads the existing source lifetime without disclosing credential material. */
export type QualifiedConnectedAccountSourceIdentity = Readonly<{
    incarnation: string;
    credentialRevision: string;
    configurationRevision: string | null;
    authenticationModeId: string;
    credentialKind?: QualifiedConnectedAccountCredentialMetadataV4['kind'];
    secretLocation?: 'broker' | 'device';
    status: ReturnType<typeof resolveQualifiedConnectedAccountStoredMetadata>["status"];
    directExportContract: ConnectedAccountDirectExportContractV1 | null;
    directExportFailure?: ConnectedAccountDirectExportProjectionV1['directExportFailure'];
    contributionContractVersion: string | null;
}>;

function projectQualifiedConnectedAccountSourceIdentity(
    current: Readonly<{ id: string; metadata: unknown; configurationRevision: string | null; authenticationModeId: string }>,
): QualifiedConnectedAccountSourceIdentity | null {
    const projection = resolveQualifiedConnectedAccountStoredMetadata({
        rowId: current.id,
        metadata: current.metadata,
    });
    const credentialRevision = projection.credentialRevision;
    if (!credentialRevision) return null;
    return {
        incarnation: current.id,
        credentialRevision,
        configurationRevision: current.configurationRevision,
        authenticationModeId: current.authenticationModeId,
        ...(projection.presentation.kind ? { credentialKind: projection.presentation.kind } : {}),
        ...(projection.presentation.secretLocation ? { secretLocation: projection.presentation.secretLocation } : {}),
        status: projection.status,
        directExportContract: projection.directExportContract,
        ...(projection.directExportFailure ? { directExportFailure: projection.directExportFailure } : {}),
        contributionContractVersion: projection.contributionContractVersion,
    };
}

function connectedAccountSourceLookupKey(
    accountId: string,
    ref: QualifiedConnectedAccountRef,
): string {
    return JSON.stringify([
        accountId,
        ref.service.pluginId,
        ref.service.localId,
        ref.accountId,
    ]);
}

type QualifiedConnectedAccountLookup = Readonly<{ accountId: string; ref: QualifiedConnectedAccountRef }>;
const QUALIFIED_CONNECTED_ACCOUNT_LOOKUP_SELECT = {
    accountId: true,
    servicePluginId: true,
    serviceLocalId: true,
    qualifiedServiceDigest: true,
    connectedAccountId: true,
    qualifiedIdentityDigest: true,
} as const satisfies Prisma.ServiceAccountTokenSelect;

const QUALIFIED_CONNECTED_ACCOUNT_SOURCE_IDENTITY_SELECT = {
    id: true,
    ...QUALIFIED_CONNECTED_ACCOUNT_LOOKUP_SELECT,
    vendor: true,
    profileId: true,
    metadata: true,
    configurationRevision: true,
    authenticationModeId: true,
} as const satisfies Prisma.ServiceAccountTokenSelect;

type QualifiedConnectedAccountLookupRow = Prisma.ServiceAccountTokenGetPayload<{
    select: typeof QUALIFIED_CONNECTED_ACCOUNT_LOOKUP_SELECT;
}>;

/** Resolve canonical keys and diagnose missing canonical rows through the same candidate lookup for all readers. */
async function readCurrentRowsByQualifiedRefsInTx<Row extends QualifiedConnectedAccountLookupRow>(
    tx: Tx,
    params: readonly QualifiedConnectedAccountLookup[],
    readRows: (where: Prisma.ServiceAccountTokenWhereInput) => Promise<readonly Row[]>,
    canonicalMismatchMessage?: string,
): Promise<readonly (Row | null)[]> {
    if (params.length === 0) return [];
    const prepared = params.map(({ accountId, ref }) => {
        return {
            accountId,
            ref,
            qualifiedIdentityDigest:
                createQualifiedConnectedAccountIdentityDigest(ref),
            qualifiedServiceDigest:
                createQualifiedConnectedAccountServiceDigest(ref.service),
            lookupKey: connectedAccountSourceLookupKey(accountId, ref),
        };
    });
    const uniqueCanonical = [...new Map(prepared.map((input) => [
        `${input.accountId}\u0000${input.qualifiedIdentityDigest}`,
        input,
    ])).values()];
    const digestsByAccount = new Map<string, string[]>();
    for (const input of uniqueCanonical) {
        const list = digestsByAccount.get(input.accountId);
        if (list) list.push(input.qualifiedIdentityDigest);
        else digestsByAccount.set(input.accountId, [input.qualifiedIdentityDigest]);
    }
    const rowByCanonicalKey = new Map<string, Row>();
    if (digestsByAccount.size > 1) {
        for (const chunk of portableQueryChunks({ values: uniqueCanonical, bindingsPerValue: 2, fixedBindings: 2 })) {
            const rows = await readRows({
                OR: chunk.map((item) => ({
                    accountId: item.accountId,
                    qualifiedIdentityDigest: item.qualifiedIdentityDigest,
                })),
            });
            for (const row of rows) {
                rowByCanonicalKey.set(`${row.accountId}\u0000${row.qualifiedIdentityDigest}`, row);
            }
        }
    } else {
        for (const [accountId, digests] of digestsByAccount) {
            for (const chunk of portableQueryChunks({ values: digests, bindingsPerValue: 1, fixedBindings: 2 })) {
                const rows = await readRows({ accountId, qualifiedIdentityDigest: { in: [...chunk] } });
                for (const row of rows) {
                    rowByCanonicalKey.set(`${row.accountId}\u0000${row.qualifiedIdentityDigest}`, row);
                }
            }
        }
    }
    const missing = uniqueCanonical.filter((input) => !rowByCanonicalKey.has(
        `${input.accountId}\u0000${input.qualifiedIdentityDigest}`,
    ));
    const fallbackByLookupKey = new Map<string, number>();
    if (missing.length > 0) {
        const [accountId] = digestsByAccount.size === 1 ? digestsByAccount.keys() : [];
        const bindingsPerValue = accountId === undefined ? 4 : 3;
        for (const chunk of portableQueryChunks({ values: missing, bindingsPerValue, fixedBindings: 2 })) {
            const fallbackRows = await tx.serviceAccountToken.findMany({
                where: {
                    accountId,
                    OR: chunk.map((input) => ({
                        accountId: accountId === undefined ? input.accountId : undefined,
                        servicePluginId: input.ref.service.pluginId,
                        serviceLocalId: input.ref.service.localId,
                        connectedAccountId: input.ref.accountId,
                    })),
                },
                select: {
                    accountId: true,
                    servicePluginId: true,
                    serviceLocalId: true,
                    connectedAccountId: true,
                },
            });
            for (const row of fallbackRows) {
                const key = connectedAccountSourceLookupKey(row.accountId, {
                    service: {
                        pluginId: row.servicePluginId,
                        localId: row.serviceLocalId,
                    },
                    accountId: row.connectedAccountId,
                });
                fallbackByLookupKey.set(key, (fallbackByLookupKey.get(key) ?? 0) + 1);
            }
        }
    }

    return prepared.map((input) => {
        const canonicalKey = `${input.accountId}\u0000${input.qualifiedIdentityDigest}`;
        const current = rowByCanonicalKey.get(canonicalKey) ?? null;
        if (!current) {
            const candidateCount = fallbackByLookupKey.get(input.lookupKey) ?? 0;
            if (candidateCount > 1) {
                throw new Error("Ambiguous qualified Connected Account identity");
            }
            if (candidateCount === 1) {
                throw new Error("Qualified Connected Account digest mismatch");
            }
            return null;
        }
        if (
            current.qualifiedServiceDigest !== input.qualifiedServiceDigest
            || current.qualifiedIdentityDigest !== input.qualifiedIdentityDigest
        ) {
            throw new Error(canonicalMismatchMessage ?? "Qualified Connected Account identity digest collision");
        }
        if (
            current.servicePluginId !== input.ref.service.pluginId
            || current.serviceLocalId !== input.ref.service.localId
            || current.connectedAccountId !== input.ref.accountId
        ) {
            if (canonicalMismatchMessage === undefined) parseStoredQualifiedConnectedAccountRef(current);
            throw new Error(canonicalMismatchMessage ?? "Qualified Connected Account identity digest collision");
        }
        return current;
    });
}

/** Reads administration source facts without disclosing credential material. */
export async function readQualifiedConnectedAccountSourceIdentitiesInTx(
    tx: Tx,
    params: readonly QualifiedConnectedAccountLookup[],
): Promise<readonly (QualifiedConnectedAccountSourceIdentity | null)[]> {
    const lookups = params.map(({ accountId, ref }) => ({ accountId, ref: QualifiedConnectedAccountRefSchema.parse(ref) }));
    const rows = await readCurrentRowsByQualifiedRefsInTx(tx, lookups,
        where => tx.serviceAccountToken.findMany({ where, select: QUALIFIED_CONNECTED_ACCOUNT_SOURCE_IDENTITY_SELECT }),
    );
    return rows.map(row => row ? projectQualifiedConnectedAccountSourceIdentity(row) : null);
}

/** Reads one existing source lifetime without disclosing credential material. */
export async function readQualifiedConnectedAccountSourceIdentityInTx(
    tx: Tx,
    params: Readonly<{ accountId: string; ref: QualifiedConnectedAccountRef }>,
): Promise<QualifiedConnectedAccountSourceIdentity | null> {
    return (await readQualifiedConnectedAccountSourceIdentitiesInTx(tx, [params]))[0] ?? null;
}

/**
 * Saved Secret resources held by this Account's Connected Account credentials.
 * The server-visible custody fact lets the resource owner refuse deleting a
 * resource a credential still references, in either Account mode.
 */
async function listQualifiedConnectedAccountCredentialSavedSecretBindingsInTx(tx: Tx, accountId: string) {
    const rows = await tx.serviceAccountToken.findMany({
        where: { accountId },
        select: {
            id: true, metadata: true, servicePluginId: true, serviceLocalId: true,
            connectedAccountId: true, qualifiedServiceDigest: true, qualifiedIdentityDigest: true,
        },
    });
    return rows.map(row => ({
        row,
        resourceIds: resolveQualifiedConnectedAccountStoredMetadata({ rowId: row.id, metadata: row.metadata }).savedSecretResourceIds,
    }));
}

export async function listQualifiedConnectedAccountCredentialSavedSecretResourceIdsInTx(
    tx: Tx,
    accountId: string,
): Promise<ReadonlySet<string>> {
    const bindings = await listQualifiedConnectedAccountCredentialSavedSecretBindingsInTx(tx, accountId);
    return new Set(bindings.flatMap(binding => binding.resourceIds));
}

/** Read the persisted custody references without opening credentials. */
export async function listQualifiedConnectedAccountRefsHoldingSavedSecretInTx(
    tx: Tx, accountId: string, resourceId: string,
): Promise<readonly QualifiedConnectedAccountRef[]> {
    const bindings = await listQualifiedConnectedAccountCredentialSavedSecretBindingsInTx(tx, accountId);
    return bindings.filter(binding => binding.resourceIds.includes(resourceId)).map(binding => parseStoredQualifiedConnectedAccountRef(binding.row));
}

/**
 * Whether this account certainly still has the key it had at `since`. A renewal and health keep the key; its settings and
 * the Saved Secrets it holds also change without a new key, so `false` means "maybe not", never "certainly another key".
 */
export async function isQualifiedConnectedAccountKeyUnchangedSinceInTx(tx: Tx, params: Readonly<{
    accountId: string; ref: QualifiedConnectedAccountRef; since: Date;
}>): Promise<boolean> {
    const current = await readCurrentByQualifiedRef(tx, params.accountId, params.ref);
    if (!current || current.updatedAt >= params.since) return false;
    const { savedSecretResourceIds } = resolveQualifiedConnectedAccountStoredMetadata({ rowId: current.id, metadata: current.metadata });
    return await tx.savedSecretResource.count({ where: { id: { in: [...savedSecretResourceIds] }, updatedAt: { gte: params.since } } }) === 0;
}

/** Rows whose lifetime follows a credential when it is still needed for computer cleanup. */
export async function readQualifiedConnectedAccountCredentialCustodiesInTx(
    tx: Tx,
    inputs: readonly QualifiedConnectedAccountLookup[],
) {
    const rows = await readCurrentRowsByQualifiedRefsInTx(tx, inputs,
        where => tx.serviceAccountToken.findMany({
            where, select: { ...QUALIFIED_CONNECTED_ACCOUNT_LOOKUP_SELECT, id: true, metadata: true },
        }),
    );
    return rows.map(current => {
        if (!current) return null;
        const { credentialRevision, savedSecretResourceIds, presentation } = resolveQualifiedConnectedAccountStoredMetadata({
            rowId: current.id, metadata: current.metadata,
        });
        return { id: current.id, credentialRevision, savedSecretResourceIds, secretLocation: presentation.secretLocation };
    });
}

export async function readQualifiedConnectedAccountCredentialCustodyInTx(
    tx: Tx,
    input: QualifiedConnectedAccountLookup,
) {
    return (await readQualifiedConnectedAccountCredentialCustodiesInTx(tx, [input]))[0] ?? null;
}

export async function readQualifiedConnectedServiceCredentialMutationBasisInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<Readonly<{
    credentialRevision: string | null;
    configurationRevision: string | null;
    /** Non-empty for a credential whose secrets are Saved Secret resources. */
    savedSecretResourceIds: readonly string[];
}> | null> {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    const current = await readCurrentByQualifiedRef(
        tx,
        params.accountId,
        ref,
    );
    if (!current) return null;
    if (
        (current.configurationRevision === null)
        !== (current.configurationContent === null)
    ) {
        throw new Error(
            "Qualified Connected Account configuration sidecar is incomplete",
        );
    }
    return {
        credentialRevision:
            resolveQualifiedConnectedAccountCredentialRevision({
                rowId: current.id,
                metadata: current.metadata,
            }),
        configurationRevision: current.configurationRevision,
        savedSecretResourceIds: resolveQualifiedConnectedAccountStoredMetadata({
            rowId: current.id,
            metadata: current.metadata,
        }).savedSecretResourceIds,
    };
}

function prepareQualifiedConnectedAccountCredentialCreate(params: Readonly<{
    accountId: string;
    ref: QualifiedConnectedAccountRef;
    authenticationModeId: string;
    accountMode: "plain" | "e2ee";
    content: StoredJsonContentEnvelope;
    metadata: QualifiedConnectedAccountCredentialMetadataV4;
    directExportContract?: ConnectedAccountDirectExportContractV1 | null;
    contributionContractVersion?: string;
    savedSecretResourceIds?: readonly string[];
    initialConfiguration?: Readonly<{
        replacementContentEnvelope: StoredJsonContentEnvelope;
    }>;
}>): QualifiedConnectedAccountPreparedCreate {
    const credentialRevision = createConnectedServiceCredentialRevision();
    const configurationRevision = params.initialConfiguration
        ? createConfigurationRevision()
        : null;
    return {
        authenticationModeId: params.authenticationModeId,
        credentialRevision,
        credentialBytes: encodeEnvelopeForStorage({
            accountId: params.accountId,
            ref: params.ref,
            kind: "credential",
            accountMode: params.accountMode,
            content: params.content,
        }),
        metadata: {
            v: 4,
            storage: "stored_envelope_v1",
            credentialRevision,
            ...(params.directExportContract
                ? { directExportContract: params.directExportContract }
                : {}),
            ...(params.contributionContractVersion
                ? { contributionContractVersion: params.contributionContractVersion }
                : {}),
            ...(params.savedSecretResourceIds?.length
                ? { savedSecretResourceIds: [...params.savedSecretResourceIds] }
                : {}),
            values: params.metadata,
        },
        configurationRevision,
        configurationBytes: params.initialConfiguration
            ? encodeEnvelopeForStorage({
                accountId: params.accountId,
                ref: params.ref,
                kind: "configuration",
                accountMode: params.accountMode,
                content:
                    params.initialConfiguration.replacementContentEnvelope,
            })
            : null,
    };
}

function isBrokerSafeConfiguration(content: StoredJsonContentEnvelope | undefined): boolean {
    if (content?.t !== 'plain') return true;
    try {
        const { secretValues } = parseConnectedAccountConfigurationRecordContent(content.v, 'incoming');
        return Object.keys(secretValues ?? {}).length === 0;
    } catch {
        return false;
    }
}

async function mutateQualifiedConnectedServiceCredentialWithPreparedInTx(
    tx: Tx,
    params: QualifiedCredentialMutationParams,
    preparedCreate: QualifiedConnectedAccountPreparedCreate | null,
    accountEncryptionTransitionMode?: "plain" | "e2ee",
): Promise<QualifiedConnectedServiceCredentialMutationResult> {
    if (isHappierCloudCredentialDeployment() && (
        (params.content.t === 'plain' && (params.metadata.secretLocation !== 'broker'
            || !BrokerConnectedAccountCredentialV1Schema.safeParse(params.content.v).success))
        || !isBrokerSafeConfiguration(params.initialConfiguration?.replacementContentEnvelope)
    )) {
        return { status: 'broker_operation_unavailable' };
    }
    const recheckAdmission = await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'exclusive' });
    const resealingLegacy = params.expectedLegacyCiphertext !== undefined;
    if (params.expectedCredentialRevision === null && !resealingLegacy) {
        if (params.expectedConfigurationRevision !== undefined) {
            throw new Error(
                "A qualified Connected Account credential create cannot fence an existing configuration",
            );
        }
    } else if (params.expectedConfigurationRevision === undefined) {
        throw new Error(
            "A qualified Connected Account credential update requires a configuration revision fence",
        );
    }

    if (params.savedSecretRevisions && !await validateSavedSecretResourceReferencesInTx(tx, {
        accountId: params.accountId,
        ownResourcesOnly: true,
        references: params.savedSecretRevisions.map(capture => formatSharedSavedSecretRefV1(capture.resourceId)),
        savedSecretRevisions: params.savedSecretRevisions,
    })) return { status: 'saved_secret_reference_invalid' };
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, 'exclusive');
    if (fence.status !== 'ready') return { status: 'storage_mode_mismatch' };
    const accountMode = accountEncryptionTransitionMode ?? fence.account.currentness.encryptionMode;
    if (resealingLegacy && (accountEncryptionTransitionMode
        || accountMode !== 'e2ee' || fence.account.accountScopedWriteV2At === null)) {
        return { status: 'revision_required' };
    }
    if (!isEnvelopeModeCompatible(accountMode, params.content)
        || (
            params.initialConfiguration
            && !isEnvelopeModeCompatible(
                accountMode,
                params.initialConfiguration.replacementContentEnvelope,
            )
        )) {
        return { status: "storage_mode_mismatch" };
    }

    const writes: AccountScopedWrite[] = [];
    if (params.content.t === "encrypted") {
        writes.push({ kind: "connected_service_credential", ciphertext: params.content.c });
    }
    const initialConfiguration = params.initialConfiguration?.replacementContentEnvelope;
    if (initialConfiguration?.t === "encrypted") {
        writes.push({ kind: "qualified_connected_account_configuration", ciphertext: initialConfiguration.c });
    }
    const rejection = accountEncryptionTransitionMode
        ? await readAccountScopedTargetWritesRejectionInTx(tx, params.accountId, accountEncryptionTransitionMode, writes, fence)
        : await readAccountScopedWritesRejectionInTx(tx, params.accountId, writes, fence);
    if (rejection) return rejection;

    const current = await readCurrentByQualifiedRef(tx, params.accountId, params.ref);
    const currentProjection = current
        ? resolveQualifiedConnectedAccountStoredMetadata({ rowId: current.id, metadata: current.metadata })
        : null;
    const currentCredentialRevision = currentProjection?.credentialRevision ?? null;
    const currentConfigurationRevision = current?.configurationRevision ?? null;
    if (resealingLegacy) {
        const previous = current && (currentProjection?.format === 'legacy_v2' || currentProjection?.format === 'legacy_v3')
            ? decodeQualifiedConnectedServiceCredentialRowContent({
                accountId: params.accountId, ref: params.ref, row: current, isV4: false,
            })
            : null;
        if (previous?.t !== 'encrypted' || previous.c !== params.expectedLegacyCiphertext) {
            return { status: 'superseded', reason: 'credential_revision_mismatch',
                credentialRevision: currentCredentialRevision, configurationRevision: currentConfigurationRevision };
        }
    } else if (current && currentCredentialRevision === null) {
        return { status: "revision_required" };
    }
    if (
        current
        && params.expectedCredentialRevision === null
        && preparedCreate
        && doesQualifiedConnectedAccountPreparedCreateWinnerMatch({
            prepared: preparedCreate,
            winner: current,
        })
    ) {
        return {
            status: "written",
            credentialRevision: preparedCreate.credentialRevision,
            configurationRevision: preparedCreate.configurationRevision,
            sourceChange: "source",
        };
    }
    if (params.expectedCredentialRevision !== currentCredentialRevision) {
        return {
            status: "superseded",
            reason: "credential_revision_mismatch",
            credentialRevision: currentCredentialRevision,
            configurationRevision: currentConfigurationRevision,
        };
    }
    if ((params.expectedCredentialRevision !== null || resealingLegacy)
        && params.expectedConfigurationRevision !== currentConfigurationRevision) {
        return {
            status: "superseded",
            reason: "configuration_revision_mismatch",
            credentialRevision: currentCredentialRevision,
            configurationRevision: currentConfigurationRevision,
        };
    }
    if (current && current.authenticationModeId !== params.authenticationModeId) {
        return { status: "authentication_mode_mismatch" };
    }
    if ('transferToBroker' in params && params.transferToBroker) {
        if (currentProjection?.presentation.kind !== 'oauth'
            || currentProjection.presentation.secretLocation === 'broker'
            || params.metadata.kind !== 'oauth' || params.metadata.secretLocation !== 'broker') {
            return { status: 'broker_operation_unavailable' };
        }
        if (!readHostedBrokerCredentialRefreshModes(params.ref.service.pluginId, params.ref.service.localId)
            .includes(params.authenticationModeId)) {
            return { status: 'broker_operation_unavailable' };
        }
        if (current?.refreshLeaseExpiresAt && current.refreshLeaseExpiresAt > (params.now ?? new Date())) {
            return { status: 'superseded', reason: 'concurrent_mutation',
                credentialRevision: currentCredentialRevision, configurationRevision: currentConfigurationRevision };
        }
    }
    if (params.refreshLeaseOwnerId !== undefined) {
        const now = params.now ?? new Date();
        if (
            current?.refreshLeaseOwnerMachineId !== params.refreshLeaseOwnerId
            || current.refreshLeaseExpiresAt === null
            || current.refreshLeaseExpiresAt.getTime() <= now.getTime()
        ) {
            return {
                status: "superseded",
                reason: "refresh_lease_lost",
                credentialRevision: currentCredentialRevision,
                configurationRevision: currentConfigurationRevision,
            };
        }
    }
    // One record per key (F2): once a credential's key is held by Saved Secret
    // records, no writer (Action edit, daemon reconnect, promotion) may swap or
    // drop that set; the new key rotates the held record. Omitting the set
    // (re-seal, Account-mode migration) keeps it.
    const heldSavedSecretResourceIds = currentProjection?.savedSecretResourceIds ?? [];
    if (heldSavedSecretResourceIds.length > 0 && params.savedSecretResourceIds !== undefined
        && (params.savedSecretResourceIds.length !== heldSavedSecretResourceIds.length
            || params.savedSecretResourceIds.some(id => !heldSavedSecretResourceIds.includes(id)))) {
        return { status: "saved_secret_held" };
    }
    if (params.savedSecretResourceUpdates?.some(update => !heldSavedSecretResourceIds.includes(update.resourceId))) {
        return { status: "saved_secret_reference_invalid" };
    }
    const metadataSettlement =
        settleQualifiedConnectedAccountCredentialMetadata({
            current: currentProjection?.presentation,
            incoming: resealingLegacy && currentProjection ? currentProjection.presentation : params.metadata,
            allowProviderIdentityChange:
                params.reconnect?.allowProviderIdentityChange === true,
            preserveAuthenticationProvenance: params.refreshLeaseOwnerId !== undefined,
        });
    if (metadataSettlement.status === "provider_identity_mismatch") {
        return metadataSettlement;
    }

    const effectivePreparedCreate = !current
        && params.expectedCredentialRevision === null && !resealingLegacy
        ? preparedCreate ?? prepareQualifiedConnectedAccountCredentialCreate({
            accountId: params.accountId,
            ref: params.ref,
            authenticationModeId: params.authenticationModeId,
            accountMode,
            content: params.content,
            metadata: metadataSettlement.metadata,
            ...(params.directExportContract
                ? { directExportContract: params.directExportContract }
                : {}),
            ...(params.contributionContractVersion
                ? { contributionContractVersion: params.contributionContractVersion }
                : {}),
            ...(params.savedSecretResourceIds
                ? { savedSecretResourceIds: params.savedSecretResourceIds }
                : {}),
            ...(params.initialConfiguration
                ? { initialConfiguration: params.initialConfiguration }
                : {}),
        })
        : null;
    const credentialRevision = effectivePreparedCreate?.credentialRevision
        ?? createConnectedServiceCredentialRevision();
    const authenticationModeUnchanged = current?.authenticationModeId
        === params.authenticationModeId;
    const retainedDirectExportContract = params.directExportContract === undefined
        ? authenticationModeUnchanged
            ? currentProjection?.directExportContract ?? null
            : null
        : params.directExportContract;
    const retainedContributionContractVersion = params.contributionContractVersion
        ?? (authenticationModeUnchanged
            ? currentProjection?.contributionContractVersion ?? null
            : null);
    const retainedSavedSecretResourceIds = params.savedSecretResourceIds
        ?? (authenticationModeUnchanged ? currentProjection?.savedSecretResourceIds ?? [] : []);
    const createdSavedSecretResourceIds = params.createdSavedSecretResourceIds
        ?? currentProjection?.createdSavedSecretResourceIds?.filter(id => retainedSavedSecretResourceIds.includes(id));
    const metadata: QualifiedConnectedServiceCredentialStoredMetadataV4 = {
        ...(effectivePreparedCreate?.metadata ?? {
            v: 4,
            storage: "stored_envelope_v1",
            values: metadataSettlement.metadata,
            credentialRevision,
            ...(retainedDirectExportContract !== null
                ? { directExportContract: retainedDirectExportContract }
                : {}),
            ...(retainedContributionContractVersion
                ? { contributionContractVersion: retainedContributionContractVersion }
                : {}),
            ...(retainedSavedSecretResourceIds.length
                ? { savedSecretResourceIds: [...retainedSavedSecretResourceIds] }
                : {}),
            ...(currentProjection?.health
                ? { health: currentProjection.health }
                : {}),
        }),
        ...(createdSavedSecretResourceIds?.length ? { createdSavedSecretResourceIds: [...createdSavedSecretResourceIds] } : {}),
    };
    const identity = createServiceAccountTokenIdentityFields({
        ref: params.ref,
        authenticationModeId: params.authenticationModeId,
    });
    const token = effectivePreparedCreate?.credentialBytes
        ?? encodeEnvelopeForStorage({
            accountId: params.accountId,
            ref: params.ref,
            kind: "credential",
            accountMode,
            content: params.content,
        });

    if (!current) {
        const configurationRevision =
            effectivePreparedCreate?.configurationRevision ?? null;
        await tx.serviceAccountToken.create({
            data: {
                accountId: params.accountId,
                ...identity,
                vendor: params.legacyIdentity?.serviceId ?? null,
                profileId: params.legacyIdentity?.profileId ?? null,
                token,
                metadata: metadata as unknown as Prisma.InputJsonValue,
                configurationRevision,
                ...(params.legacyExpiresAt !== undefined
                    ? { expiresAt: params.legacyExpiresAt }
                    : {}),
                ...(effectivePreparedCreate?.configurationBytes
                    ? {
                        configurationContent:
                            effectivePreparedCreate.configurationBytes,
                    }
                    : {}),
            },
        });
        await recheckAdmission();
        return {
            status: "written",
            credentialRevision,
            configurationRevision,
            sourceChange: "source",
        };
    }

    const write = await tx.serviceAccountToken.updateMany({
        where: { id: current.id, updatedAt: current.updatedAt },
        data: {
            updatedAt: (params.refreshLeaseOwnerId === undefined ? nextUpdatedAt : nextUpdatedAtOfSameKey)(current.updatedAt),
            token,
            metadata: metadata as unknown as Prisma.InputJsonValue,
            refreshLeaseOwnerMachineId: null,
            refreshLeaseExpiresAt: null,
            ...(params.legacyExpiresAt !== undefined
                ? { expiresAt: params.legacyExpiresAt }
                : {}),
        },
    });
    if (write.count !== 1) {
        const latest = await readCurrentByQualifiedRef(tx, params.accountId, params.ref);
        return {
            status: "superseded",
            reason: "concurrent_mutation",
            credentialRevision: latest
                    ? resolveQualifiedConnectedAccountCredentialRevision({
                    rowId: latest.id,
                    metadata: latest.metadata,
                })
                : null,
            configurationRevision: latest?.configurationRevision ?? null,
        };
    }
    const previousPresentation = currentProjection?.presentation;
    const nextPresentation = metadataSettlement.metadata;
    const identityChanged = (previousPresentation?.providerIdentity?.accountId ?? null) !== (nextPresentation.providerIdentity?.accountId ?? null)
        || (previousPresentation?.providerIdentity?.organizationId ?? null) !== (nextPresentation.providerIdentity?.organizationId ?? null);
    if (accountMode === 'e2ee' && !accountEncryptionTransitionMode) {
        const rotatesStaticKey = !identityChanged && !resealingLegacy
            && previousPresentation?.kind === 'token' && nextPresentation.kind === 'token'
            && previousPresentation.secretLocation !== 'broker' && previousPresentation.secretLocation === nextPresentation.secretLocation;
        // Clear this profile's old copy before writing its held Secrets, whose independent edits withdraw affected copies.
        await withdrawHomeCloudCredentialCopiesInTx(tx, {
            ownerAccountId: params.accountId, ref: params.ref,
            ...(rotatesStaticKey ? { retainConsent: true as const } : {}),
        });
    }
    // A held key changes only with the exact credential revision it was edited
    // against: a refused resource write rolls this credential write back too.
    for (const update of params.savedSecretResourceUpdates ?? []) {
        const updated = await updateSavedSecretResourceInTx(tx, {
            accountId: params.accountId, ...update,
            ...(accountMode === 'e2ee' && !accountEncryptionTransitionMode
                ? { connectedAccountCredentialWrite: params.ref } : {}),
        });
        if (!updated.ok) throw new SavedSecretResourceTransactionAbort(updated.error === 'backup_rekey_required' ? 'references_conflict' : updated.error);
    }
    if (identityChanged) {
        await clearProviderUsageSourceForIdentityChange(tx, {
            accountId: params.accountId,
            qualifiedIdentityDigest: identity.qualifiedIdentityDigest,
            credentialId: current.id,
        });
    }
    await recheckAdmission();
    return {
        status: "written",
        credentialRevision,
        configurationRevision: currentConfigurationRevision,
        ...(params.reconnect && currentProjection?.status === 'connected'
            && projectQualifiedConnectedAccountPublicAuthenticationModeId({
                service: params.ref.service, authenticationModeId: current.authenticationModeId,
            }) !== null ? { signedIn: true as const } : {}),
        sourceChange: isQualifiedConnectedAccountCredentialRotation({ current, metadata }) ? "credential_rotation" : "source",
    };
}

/**
 * A rotation changes the credential and its revision but nothing else of the
 * source identity Team resolution reads (lifetime, status, export contract and
 * failure, configuration and authentication mode), e.g. a healthy token refresh.
 */
function isQualifiedConnectedAccountCredentialRotation(input: Readonly<{
    current: NonNullable<Awaited<ReturnType<typeof readCurrentByQualifiedRef>>>;
    metadata: QualifiedConnectedServiceCredentialStoredMetadataV4;
}>): boolean {
    const withoutRevision = (identity: QualifiedConnectedAccountSourceIdentity | null) => {
        if (identity === null) return null;
        const { credentialRevision: _revision, ...rest } = identity;
        return rest;
    };
    const previous = withoutRevision(projectQualifiedConnectedAccountSourceIdentity(input.current));
    const next = withoutRevision(projectQualifiedConnectedAccountSourceIdentity({ ...input.current, metadata: input.metadata }));
    return previous !== null && next !== null && sameStrictJsonValue(previous, next);
}

export async function mutateQualifiedConnectedServiceCredentialInTx(
    tx: Tx,
    params: QualifiedCredentialMutationParams,
): Promise<QualifiedConnectedServiceCredentialMutationResult> {
    return await mutateQualifiedConnectedServiceCredentialWithPreparedInTx(
        tx,
        params,
        null,
    );
}

export async function migrateQualifiedConnectedServiceCredentialInTx(
    tx: Tx,
    params: QualifiedCredentialMutationParams,
    toMode: "plain" | "e2ee",
): Promise<QualifiedConnectedServiceCredentialMutationResult> {
    // This target-mode authority is scoped to the Account transition transaction;
    // ordinary credential writers continue to derive mode from the Account row.
    return await mutateQualifiedConnectedServiceCredentialWithPreparedInTx(
        tx,
        params,
        null,
        toMode,
    );
}

function canonicalizeQualifiedCredentialMutation(
    params: QualifiedCredentialMutationParams,
): QualifiedCredentialMutationParams {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    const authenticationModeId =
        PluginContributionLocalIdSchema.parse(params.authenticationModeId);
    const mappedLegacyIdentity =
        resolveQualifiedConnectedAccountLegacyIdentity({
            ref,
            authenticationModeId,
        });
    if (params.legacyIdentity) {
        assertQualifiedConnectedAccountLegacyIdentityMatches({
            ref,
            authenticationModeId,
            legacyIdentity: params.legacyIdentity,
        });
    }
    const canonicalBase = {
        accountId: params.accountId,
        ref,
        authenticationModeId,
        metadata:
            QualifiedConnectedAccountCredentialMetadataV4Schema.parse(
                params.metadata,
            ),
        content: StoredJsonContentEnvelopeSchema.parse(params.content),
        ...(params.reconnect ? { reconnect: params.reconnect } : {}),
        ...(params.directExportContract !== undefined
            ? { directExportContract: params.directExportContract }
            : {}),
        ...(params.contributionContractVersion
            ? { contributionContractVersion: params.contributionContractVersion }
            : {}),
        ...(params.savedSecretResourceIds
            ? { savedSecretResourceIds: [...params.savedSecretResourceIds] }
            : {}),
        ...(params.savedSecretRevisions ? { savedSecretRevisions: params.savedSecretRevisions } : {}),
        ...(params.savedSecretResourceUpdates ? { savedSecretResourceUpdates: params.savedSecretResourceUpdates } : {}),
        ...(params.refreshLeaseOwnerId
            ? { refreshLeaseOwnerId: params.refreshLeaseOwnerId }
            : {}),
        ...(mappedLegacyIdentity
            ? { legacyIdentity: mappedLegacyIdentity }
            : {}),
        ...(params.now ? { now: params.now } : {}),
        ...(params.legacyExpiresAt !== undefined
            ? { legacyExpiresAt: params.legacyExpiresAt }
            : {}),
    };
    if (params.expectedLegacyCiphertext !== undefined) {
        return {
            ...canonicalBase, expectedCredentialRevision: null,
            expectedConfigurationRevision: params.expectedConfigurationRevision,
            expectedLegacyCiphertext: params.expectedLegacyCiphertext,
        };
    }
    return params.expectedCredentialRevision === null
        ? {
            ...canonicalBase,
            expectedCredentialRevision: null,
            ...(params.initialConfiguration
                ? {
                    initialConfiguration: {
                        expectedConfigurationRevision: null,
                        replacementContentEnvelope:
                            StoredJsonContentEnvelopeSchema.parse(
                                params.initialConfiguration
                                    .replacementContentEnvelope,
                            ),
                    },
                }
                : {}),
        }
        : {
            ...canonicalBase,
            expectedCredentialRevision: params.expectedCredentialRevision,
            expectedConfigurationRevision:
                params.expectedConfigurationRevision,
        };
}

export async function prepareQualifiedConnectedServiceCredentialCreate(
    params: QualifiedCredentialCreateMutationParams,
): Promise<
    | Readonly<{
        status: "prepared";
        prepared: PreparedQualifiedConnectedServiceCredentialCreate;
    }>
    | Readonly<{ status: "storage_mode_mismatch" }>
    | Readonly<{ status: "authentication_mode_mismatch" }>
> {
    const unsupportedLegacyMode =
        classifyQualifiedConnectedAccountLegacyAuthenticationMode({
            service: params.ref.service,
            authenticationModeId: params.authenticationModeId,
        });
    if (
        unsupportedLegacyMode?.support === "unsupported"
        && params.legacyIdentity === undefined
    ) {
        return { status: "authentication_mode_mismatch" };
    }
    const canonicalParams = canonicalizeQualifiedCredentialMutation(params);
    if (canonicalParams.expectedCredentialRevision !== null || canonicalParams.expectedLegacyCiphertext !== undefined) {
        throw new Error(
            "Qualified Connected Account create preparation requires null credential CAS",
        );
    }
    const account = await db.account.findUnique({
        where: { id: canonicalParams.accountId },
        select: {
            publicKey: true,
            encryptionMode: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
        },
    });
    if (!account) return { status: "storage_mode_mismatch" };
    const currentness =
        deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status === "inconsistent") {
        return { status: "storage_mode_mismatch" };
    }
    const accountMode =
        currentness.currentness.encryptionMode;
    if (
        !isEnvelopeModeCompatible(accountMode, canonicalParams.content)
        || (
            canonicalParams.initialConfiguration
            && !isEnvelopeModeCompatible(
                accountMode,
                canonicalParams.initialConfiguration
                    .replacementContentEnvelope,
            )
        )
    ) {
        return { status: "storage_mode_mismatch" };
    }
    return {
        status: "prepared",
        prepared: {
            params: canonicalParams,
            write: prepareQualifiedConnectedAccountCredentialCreate({
                accountId: canonicalParams.accountId,
                ref: canonicalParams.ref,
                authenticationModeId:
                    canonicalParams.authenticationModeId,
                accountMode,
                content: canonicalParams.content,
                metadata: canonicalParams.metadata,
                ...(canonicalParams.directExportContract
                    ? { directExportContract: canonicalParams.directExportContract }
                    : {}),
                ...(canonicalParams.contributionContractVersion
                    ? { contributionContractVersion: canonicalParams.contributionContractVersion }
                    : {}),
                ...(canonicalParams.savedSecretResourceIds
                    ? { savedSecretResourceIds: canonicalParams.savedSecretResourceIds }
                    : {}),
                ...(canonicalParams.initialConfiguration
                    ? {
                        initialConfiguration:
                            canonicalParams.initialConfiguration,
                    }
                    : {}),
            }),
        },
    };
}

function supersededPreparedCreateResult(params: Readonly<{
    current: Awaited<ReturnType<typeof readCurrentByQualifiedRef>>;
}>): QualifiedConnectedServiceCredentialMutationResult {
    return {
        status: "superseded",
        reason: "credential_revision_mismatch",
        credentialRevision: params.current
            ? resolveQualifiedConnectedAccountCredentialRevision({
                rowId: params.current.id,
                metadata: params.current.metadata,
            })
            : null,
        configurationRevision:
            params.current?.configurationRevision ?? null,
    };
}

export async function settlePreparedQualifiedConnectedServiceCredentialCreate(
    prepared: PreparedQualifiedConnectedServiceCredentialCreate,
): Promise<QualifiedConnectedServiceCredentialMutationResult> {
    try {
        return await inTx(async (tx) => {
            const result =
                await mutateQualifiedConnectedServiceCredentialWithPreparedInTx(
                    tx,
                    prepared.params,
                    prepared.write,
                );
            if (result.status === "written") {
                await recordConnectedServiceAccountProfileChange({
                    tx,
                    accountId: prepared.params.accountId,
                    service: prepared.params.ref.service,
                    reason: 'credential-create',
                });
            }
            return result;
        });
    } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        const current = await readCurrentByQualifiedRef(
            db,
            prepared.params.accountId,
            prepared.params.ref,
        );
        if (!current) {
            throw new Error(
                "Qualified Connected Account uniqueness conflict did not resolve to the requested identity",
                { cause: error },
            );
        }
        if (doesQualifiedConnectedAccountPreparedCreateWinnerMatch({
            prepared: prepared.write,
            winner: current,
        })) {
            return {
                status: "written",
                credentialRevision: prepared.write.credentialRevision,
                configurationRevision:
                    prepared.write.configurationRevision,
                sourceChange: "source",
            };
        }
        return supersededPreparedCreateResult({ current });
    }
}

export async function mutateQualifiedConnectedServiceCredential(
    params: QualifiedCredentialMutationParams,
): Promise<QualifiedConnectedServiceCredentialMutationResult> {
    const unsupportedLegacyMode =
        classifyQualifiedConnectedAccountLegacyAuthenticationMode({
            service: params.ref.service,
            authenticationModeId: params.authenticationModeId,
        });
    if (
        unsupportedLegacyMode?.support === "unsupported"
        && params.legacyIdentity === undefined
    ) {
        return { status: "authentication_mode_mismatch" };
    }
    if (params.expectedCredentialRevision === null && params.expectedLegacyCiphertext === undefined) {
        const preparation =
            await prepareQualifiedConnectedServiceCredentialCreate(params);
        if (preparation.status === "storage_mode_mismatch") {
            return preparation;
        }
        if (preparation.status === "authentication_mode_mismatch") {
            return preparation;
        }
        return await settlePreparedQualifiedConnectedServiceCredentialCreate(
            preparation.prepared,
        );
    }
    const canonicalParams =
        canonicalizeQualifiedCredentialMutation(params);
    try {
        return await inTx(async (tx) => {
            const result =
                await mutateQualifiedConnectedServiceCredentialWithPreparedInTx(
                    tx,
                    canonicalParams,
                    null,
                );
            if (result.status === "written") {
                await recordConnectedServiceAccountProfileChange({
                    tx,
                    accountId: canonicalParams.accountId,
                    service: canonicalParams.ref.service,
                    reason: 'credential-replace',
                    ...(result.signedIn ? { connectedAccountSignIn: canonicalParams.ref } : {}),
                    sourceChange: result.sourceChange,
                });
            }
            return result;
        });
    } catch (error) {
        // The transaction rolled back: a held key the write could not update is a stale reference.
        if (error instanceof SavedSecretResourceTransactionAbort) return { status: "saved_secret_reference_invalid" };
        throw error;
    }
}

export async function readQualifiedConnectedAccountConfiguration(params: Readonly<{
    accountId: string;
    target: QualifiedConnectedAccountConfigurationTargetV4;
    /** Join the caller's transaction instead of opening a snapshot. */
    tx?: Tx;
}>): Promise<
    | QualifiedConnectedAccountConfigurationSnapshotV4
    | Readonly<{ status: "storage_mode_mismatch" }>
    | null
> {
    const target =
        QualifiedConnectedAccountConfigurationTargetV4Schema.parse(
            params.target,
        );
    const read = async (tx: Tx): Promise<Awaited<ReturnType<typeof readQualifiedConnectedAccountConfiguration>>> => {
        const accountModeResult =
            await readEffectiveAccountEncryptionMode(tx, params.accountId);
        if (accountModeResult.status === "not_found") return null;
        if (accountModeResult.status === "storage_mode_mismatch") {
            return accountModeResult;
        }
        const row = await readCurrentByQualifiedRef(
            tx,
            params.accountId,
            target.ref,
        );
        if (!row) return null;
        if (row.authenticationModeId === null) {
            throw new Error(
                "Qualified Connected Account is missing its establishing authentication mode",
            );
        }
        const configuration =
            decodeQualifiedConnectedAccountConfigurationRowContent({
                accountId: params.accountId,
                ref: target.ref,
                row,
            });
        if (!configuration) return null;
        if (!isEnvelopeModeCompatible(
            accountModeResult.accountMode,
            configuration.configurationContent,
        )) {
            return { status: "storage_mode_mismatch" };
        }
        const metadata = resolveQualifiedConnectedAccountStoredMetadata({
            rowId: row.id,
            metadata: row.metadata,
        });
        const snapshot = {
            target,
            authenticationModeId:
                projectQualifiedConnectedAccountPublicAuthenticationModeId({
                    service: target.ref.service,
                    authenticationModeId: row.authenticationModeId,
                }),
            configurationRevision:
                configuration.configurationRevision,
            configurationContent:
                configuration.configurationContent,
        };
        const revision =
            projectQualifiedConnectedAccountCredentialRevisionSemantics(
                metadata,
            );
        return revision.revisionSemantics === "revisioned"
            ? {
                ...snapshot,
                revisionSemantics: "revisioned" as const,
                credentialRevision: revision.credentialRevision,
            }
            : {
                ...snapshot,
                revisionSemantics: "legacy_unfenced" as const,
                credentialRevision: null,
            };
    };
    return params.tx ? await read(params.tx) : await inReadSnapshot(read);
}

async function clearProviderUsageSourceForIdentityChange(tx: Tx, input: Readonly<{
    accountId: string;
    credentialId: string;
    qualifiedIdentityDigest: string;
}>): Promise<void> {
    await tx.connectedServiceUsageSource.deleteMany({
        where: { accountId: input.accountId, credentialId: input.credentialId },
    });
    await clearQualifiedUsageOwnershipRefusal(tx, input);
}

export type QualifiedConnectedAccountConfigurationMutationParams = Readonly<{
    accountId: string;
    target: QualifiedConnectedAccountConfigurationTargetV4;
    expectedCredentialRevision: string;
    expectedConfigurationRevision: string | null;
    replacementContentEnvelope: StoredJsonContentEnvelope;
    scopeChange?: QualifiedConnectedAccountConfigurationPatchV4['scopeChange'];
}>;

export async function mutateQualifiedConnectedAccountConfigurationInTx(
    tx: Tx,
    params: QualifiedConnectedAccountConfigurationMutationParams,
): Promise<QualifiedConnectedAccountConfigurationMutationResult> {
    return await mutateQualifiedConnectedAccountConfigurationForModeInTx(
        tx,
        params,
    );
}

export async function migrateQualifiedConnectedAccountConfigurationInTx(
    tx: Tx,
    params: QualifiedConnectedAccountConfigurationMutationParams,
    toMode: "plain" | "e2ee",
): Promise<QualifiedConnectedAccountConfigurationMutationResult> {
    // This target-mode authority is scoped to the Account transition transaction;
    // ordinary configuration writers continue to derive mode from the Account row.
    return await mutateQualifiedConnectedAccountConfigurationForModeInTx(
        tx,
        params,
        toMode,
    );
}

async function mutateQualifiedConnectedAccountConfigurationForModeInTx(
    tx: Tx,
    params: QualifiedConnectedAccountConfigurationMutationParams,
    accountEncryptionTransitionMode?: "plain" | "e2ee",
): Promise<QualifiedConnectedAccountConfigurationMutationResult> {
    const recheckAdmission = await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'content' });
    const account = await tx.account.findUnique({
        where: { id: params.accountId },
        select: {
            publicKey: true,
            encryptionMode: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
            accountScopedWriteV2At: true,
        },
    });
    if (!account) return { status: "not_found" };
    const currentness =
        deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness.status === "inconsistent") {
        return { status: "storage_mode_mismatch" };
    }
    const accountMode =
        accountEncryptionTransitionMode
        ?? currentness.currentness.encryptionMode;
    if (!isEnvelopeModeCompatible(
        accountMode,
        params.replacementContentEnvelope,
    )) {
        return { status: "storage_mode_mismatch" };
    }
    if (isHappierCloudCredentialDeployment() && !isBrokerSafeConfiguration(params.replacementContentEnvelope)) {
        return { status: 'broker_operation_unavailable' };
    }
    if (params.replacementContentEnvelope.t === "encrypted") {
        const writes = [{
            kind: "qualified_connected_account_configuration", ciphertext: params.replacementContentEnvelope.c,
        }] satisfies AccountScopedWrite[];
        const allowed = accountEncryptionTransitionMode
            ? !await readAccountScopedTargetWritesRejectionInTx(tx, params.accountId, accountEncryptionTransitionMode, writes)
            : areAccountScopedWritesAllowedForFencedRow(account, writes);
        if (!allowed) return { status: "storage_mode_mismatch" };
    }

    const row = await readCurrentByQualifiedRef(
        tx,
        params.accountId,
        params.target.ref,
    );
    if (!row) return { status: "not_found" };
    const credentialRevision = resolveQualifiedConnectedAccountCredentialRevision({
        rowId: row.id,
        metadata: row.metadata,
    });
    if (credentialRevision === null) {
        return { status: "revision_required" };
    }
    if (params.expectedCredentialRevision !== credentialRevision) {
        return {
            status: "superseded",
            reason: "credential_revision_mismatch",
            credentialRevision,
            configurationRevision: row.configurationRevision,
        };
    }
    if (params.expectedConfigurationRevision !== row.configurationRevision) {
        return {
            status: "superseded",
            reason: "configuration_revision_mismatch",
            credentialRevision,
            configurationRevision: row.configurationRevision,
        };
    }

    const scopeChange = params.scopeChange;
    let updatedMetadata: QualifiedConnectedServiceCredentialStoredMetadataV4 | undefined;
    let organizationChanged = false;
    if (scopeChange) {
        if (!row.metadata || typeof row.metadata !== 'object' || !('v' in row.metadata) || row.metadata.v !== 4) {
            return { status: "revision_required" };
        }
        const stored = parseQualifiedConnectedServiceCredentialStoredMetadataV4(row.metadata);
        const values = stored.values;
        const { selectedScopeId, organizationId, displayName } = scopeChange;
        organizationChanged = organizationId !== undefined && organizationId !== (values.providerIdentity?.organizationId ?? null);
        updatedMetadata = {
            ...stored,
            values: {
                ...values,
                ...(displayName ? { displayName } : {}),
                ...(organizationId !== undefined ? { providerIdentity: { ...values.providerIdentity, organizationId } } : {}),
                scopeSelection: {
                    selectedScopeId,
                    scopes: values.scopeSelection?.scopes ?? [],
                },
            },
        };
    }
    const configurationRevision = createConfigurationRevision();
    const write = await tx.serviceAccountToken.updateMany({
        where: {
            id: row.id,
            updatedAt: row.updatedAt,
            configurationRevision: row.configurationRevision,
        },
        data: {
            updatedAt: nextUpdatedAt(row.updatedAt),
            configurationRevision,
            ...(updatedMetadata ? { metadata: updatedMetadata } : {}),
            configurationContent: encodeEnvelopeForStorage({
                accountId: params.accountId,
                ref: params.target.ref,
                kind: "configuration",
                accountMode,
                content: params.replacementContentEnvelope,
            }),
        },
    });
    if (write.count !== 1) {
        const latest = await readCurrentByQualifiedRef(
            tx,
            params.accountId,
            params.target.ref,
        );
        if (!latest) return { status: "not_found" };
        const latestCredentialRevision =
            resolveQualifiedConnectedAccountCredentialRevision({
                rowId: latest.id,
                metadata: latest.metadata,
            });
        if (latestCredentialRevision === null) {
            return { status: "revision_required" };
        }
        return {
            status: "superseded",
            reason: "concurrent_mutation",
            credentialRevision: latestCredentialRevision,
            configurationRevision: latest.configurationRevision,
        };
    }
    if (organizationChanged) {
        await clearProviderUsageSourceForIdentityChange(tx, {
            accountId: params.accountId,
            qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(params.target.ref),
            credentialId: row.id,
        });
    }
    await recheckAdmission();
    return {
        status: "written",
        credentialRevision,
        configurationRevision,
    };
}

export async function mutateQualifiedConnectedAccountConfiguration(
    params: QualifiedConnectedAccountConfigurationMutationParams,
): Promise<QualifiedConnectedAccountConfigurationMutationResult> {
    const canonicalParams = {
        ...params,
        target: QualifiedConnectedAccountConfigurationTargetV4Schema.parse(
            params.target,
        ),
        replacementContentEnvelope: StoredJsonContentEnvelopeSchema.parse(
            params.replacementContentEnvelope,
        ),
    };
    return await inTx(async (tx) => {
        const result =
            await mutateQualifiedConnectedAccountConfigurationInTx(
                tx,
                canonicalParams,
            );
        if (result.status === "written") {
            await recordConnectedServiceAccountProfileChange({
                tx,
                accountId: params.accountId,
                service: canonicalParams.target.ref.service,
                reason: 'configuration',
            });
        }
        return result;
    });
}

type QualifiedConnectedAccountListStorage = Pick<
    Tx,
    "$queryRaw"
>;

function qualifiedConnectedAccountMigrationKey(
    ref: QualifiedConnectedAccountRef,
): string {
    return JSON.stringify([
        ref.service.pluginId,
        ref.service.localId,
        ref.accountId,
    ]);
}

function legacyConnectedAccountMigrationKey(
    identity: Readonly<{ serviceId: string; profileId: string }>,
): string {
    return JSON.stringify([identity.serviceId, identity.profileId]);
}

export async function isQualifiedConnectedAccountMigrationInventoryCompleteInTx(
    tx: Pick<Tx, "serviceAccountToken">,
    params: Readonly<{
        accountId: string;
        legacyCredentials: readonly Readonly<{
            serviceId: string;
            profileId: string;
        }>[];
        qualifiedCredentials: readonly Readonly<{
            ref: QualifiedConnectedAccountRef;
        }>[];
    }>,
): Promise<boolean> {
    if (
        params.legacyCredentials.length === 0
        && params.qualifiedCredentials.length === 0
    ) {
        return await tx.serviceAccountToken.count({
            where: { accountId: params.accountId },
        }) === 0;
    }

    const incomingLegacyKeys = new Set(
        params.legacyCredentials.map((credential) => {
            resolveLegacyServiceAccountTokenIdentityFields({
                serviceId: credential.serviceId,
                profileId: credential.profileId,
            });
            return legacyConnectedAccountMigrationKey(credential);
        }),
    );
    const incomingQualifiedKeys = new Set(
        params.qualifiedCredentials.map((credential) =>
            qualifiedConnectedAccountMigrationKey(
                QualifiedConnectedAccountRefSchema.parse(credential.ref),
            )),
    );
    if (
        incomingLegacyKeys.size !== params.legacyCredentials.length
        || incomingQualifiedKeys.size !== params.qualifiedCredentials.length
    ) {
        return false;
    }
    const expectedRowCount =
        incomingLegacyKeys.size + incomingQualifiedKeys.size;

    const rows = await tx.serviceAccountToken.findMany({
        where: { accountId: params.accountId },
        select: {
            vendor: true,
            profileId: true,
            servicePluginId: true,
            serviceLocalId: true,
            qualifiedServiceDigest: true,
            connectedAccountId: true,
            qualifiedIdentityDigest: true,
            authenticationModeId: true,
            configurationRevision: true,
        },
        take: expectedRowCount + 1,
    });
    if (rows.length > expectedRowCount) return false;
    for (const row of rows) {
        const ref = parseStoredQualifiedConnectedAccountRef(row);
        if ((row.vendor === null) !== (row.profileId === null)) {
            throw new Error(
                "Qualified Connected Account legacy identity shadow is incomplete",
            );
        }
        const legacyIdentity = row.vendor !== null && row.profileId !== null
            ? { serviceId: row.vendor, profileId: row.profileId }
            : null;
        if (legacyIdentity) {
            assertQualifiedConnectedAccountLegacyIdentityMatches({
                ref,
                authenticationModeId: row.authenticationModeId,
                legacyIdentity,
            });
        }
        const coveredByQualified = incomingQualifiedKeys.has(
            qualifiedConnectedAccountMigrationKey(ref),
        );
        const coveredByLegacy = legacyIdentity !== null
            && incomingLegacyKeys.has(
                legacyConnectedAccountMigrationKey(legacyIdentity),
            );
        if (
            coveredByQualified === coveredByLegacy
            || (
                coveredByLegacy
                && row.configurationRevision !== null
            )
        ) {
            return false;
        }
    }
    return rows.length === expectedRowCount;
}

type QualifiedConnectedAccountListRow = Pick<
    Prisma.ServiceAccountTokenGetPayload<{}>,
    "id" | "servicePluginId" | "serviceLocalId" | "qualifiedServiceDigest"
    | "connectedAccountId" | "qualifiedIdentityDigest" | "authenticationModeId"
    | "configurationRevision"
> & {
    metadata: unknown;
    configurationContentPresent: number | bigint;
    // SQLite raw DateTime columns are milliseconds; the other clients return Date.
    createdAt: Date | number | bigint;
    expiresAt: Date | number | bigint | null;
    lastUsedAt: Date | number | bigint | null;
};

function qualifiedConnectedAccountListTimestamp(value: QualifiedConnectedAccountListRow["expiresAt"]): number | null {
    return value === null ? null : value instanceof Date ? value.getTime() : Number(value);
}

type QualifiedConnectedAccountListSelection = Readonly<{ accountId: string }> & (
    | Readonly<{ service: QualifiedConnectedAccountServiceRef; services?: never; refs?: never }>
    | Readonly<{ services: readonly QualifiedConnectedAccountServiceRef[]; service?: never; refs?: never }>
    | Readonly<{ refs: readonly QualifiedConnectedAccountRef[]; service?: never; services?: never }>
);

/** Oldest first: clients number accounts that have no name in this order, so adding one never renames an older one. */
async function listQualifiedConnectedAccountEntriesByFilterInTx(
    tx: QualifiedConnectedAccountListStorage,
    params: Readonly<{
        accountId: string;
        service?: QualifiedConnectedAccountServiceRef;
        services?: readonly QualifiedConnectedAccountServiceRef[];
        refs?: readonly QualifiedConnectedAccountRef[];
    }>,
): Promise<Array<Readonly<{
    profile: QualifiedConnectedAccountProfileV4;
    incarnation: string;
    health: ConnectedServiceCredentialHealthV1 | null;
    legacyCredentialKind: "oauth" | "token" | null;
    publishLegacyCredentialRevision: boolean;
    directExportSupport: "supported" | "unsupported";
    directExportFailure?: ConnectedAccountDirectExportProjectionV1['directExportFailure'];
}>>> {
    const refsByDigest = params.refs === undefined ? null : new Map(params.refs.map(ref => {
        const canonicalRef = QualifiedConnectedAccountRefSchema.parse(ref);
        return [createQualifiedConnectedAccountIdentityDigest(canonicalRef), canonicalRef];
    }));
    if (refsByDigest?.size === 0) return [];
    const services = params.services !== undefined
        ? params.services.map(service => QualifiedConnectedAccountServiceRefSchema.parse(service))
        : params.service
            ? [QualifiedConnectedAccountServiceRefSchema.parse(params.service)]
        : null;
    const servicesByDigest = services
        ? new Map(services.map(service => [createQualifiedConnectedAccountServiceDigest(service), service]))
        : null;
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const quote = provider === "mysql" ? "`" : '"';
    // Identifiers below are fixed schema names; account/service values remain bound.
    const identifier = (name: string) => prismaRuntime.raw(`${quote}${name}${quote}`);
    const sql = prismaRuntime.sql;
    if (servicesByDigest !== null && servicesByDigest.size === 0) return [];
    // Prisma select cannot project byte-column presence. Keep the sidecar check
    // in this same statement snapshot without transferring either content body.
    const selectedRows: QualifiedConnectedAccountListRow[] = [];
    const serviceChunks = servicesByDigest === null ? [null]
        : portableQueryChunks({
            values: [...servicesByDigest.keys()],
            bindingsPerValue: 1,
            fixedBindings: refsByDigest === null ? 1 : 2,
        });
    let totalChunkQueries = 0;
    for (const serviceDigests of serviceChunks) {
        const serviceFilter = serviceDigests === null
            ? prismaRuntime.empty
            : sql`AND ${identifier("qualified_service_digest")} IN (${prismaRuntime.join([...serviceDigests])})`;
        const serviceBindings = serviceDigests === null ? 0 : serviceDigests.length;
        const identityChunks = refsByDigest === null ? [null]
            : portableQueryChunks({
                values: [...refsByDigest.keys()],
                bindingsPerValue: 1,
                fixedBindings: 1 + serviceBindings,
            });
        for (const identities of identityChunks) {
            totalChunkQueries += 1;
            const identityFilter = identities === null ? prismaRuntime.empty
                : sql`AND ${identifier('qualified_identity_digest')} IN (${prismaRuntime.join([...identities])})`;
            const chunkRows = await tx.$queryRaw<QualifiedConnectedAccountListRow[]>(sql`
            SELECT ${identifier("id")},
                ${identifier("service_plugin_id")} AS ${identifier("servicePluginId")},
                ${identifier("service_local_id")} AS ${identifier("serviceLocalId")},
                ${identifier("qualified_service_digest")} AS ${identifier("qualifiedServiceDigest")},
                ${identifier("connected_account_id")} AS ${identifier("connectedAccountId")},
                ${identifier("qualified_identity_digest")} AS ${identifier("qualifiedIdentityDigest")},
                ${identifier("authentication_mode_id")} AS ${identifier("authenticationModeId")},
                ${identifier("configuration_revision")} AS ${identifier("configurationRevision")},
                CASE WHEN ${identifier("configuration_content")} IS NULL THEN 0 ELSE 1 END AS ${identifier("configurationContentPresent")},
                ${identifier("metadata")}, ${identifier("createdAt")}, ${identifier("expiresAt")}, ${identifier("lastUsedAt")}
            FROM ${identifier("ServiceAccountToken")}
            WHERE ${identifier("accountId")} = ${params.accountId}
                ${serviceFilter}
                ${identityFilter}
            ORDER BY ${identifier("createdAt")} ASC, ${identifier("connected_account_id")} ASC, ${identifier("id")} ASC
            `);
            for (const row of chunkRows) selectedRows.push(row);
        }
    }
    if (totalChunkQueries > 1) {
        selectedRows.sort((left, right) =>
            (qualifiedConnectedAccountListTimestamp(left.createdAt) ?? 0) - (qualifiedConnectedAccountListTimestamp(right.createdAt) ?? 0)
            || (left.connectedAccountId < right.connectedAccountId ? -1 : left.connectedAccountId > right.connectedAccountId ? 1 : 0)
            || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
        );
    }
    const rows = selectedRows.filter((row) => {
        const canonicalValues = [
            row.servicePluginId,
            row.serviceLocalId,
            row.qualifiedServiceDigest,
            row.connectedAccountId,
            row.qualifiedIdentityDigest,
            row.authenticationModeId,
        ];
        const presentCount = canonicalValues.filter(
            (value) => typeof value === "string" && value.length > 0,
        ).length;
        if (presentCount === 0 && servicesByDigest === null) return false;
        if (presentCount !== canonicalValues.length) {
            throw new Error(
                "Qualified Connected Account canonical identity is incomplete",
            );
        }
        return true;
    });
    return rows.map((row) => {
        const ref = parseStoredQualifiedConnectedAccountRef(row);
        const selectedRef = refsByDigest?.get(row.qualifiedIdentityDigest ?? '');
        if (refsByDigest !== null && (!selectedRef || !sameQualifiedConnectedAccountRef(ref, selectedRef))) {
            throw new Error('Qualified Connected Account selected identity digest mismatch');
        }
        const rowService = ref.service;
        const service = servicesByDigest?.get(row.qualifiedServiceDigest ?? "");
        if (
            servicesByDigest !== null
            && (
                !service
                || row.servicePluginId !== service.pluginId
                || row.serviceLocalId !== service.localId
            )
        ) {
            throw new Error(
                "Qualified Connected Account list identity digest mismatch",
            );
        }
        if (
            (row.configurationRevision === null)
            !== (Number(row.configurationContentPresent) === 0)
        ) {
            throw new Error(
                "Qualified Connected Account configuration sidecar is incomplete",
            );
        }
        const storedMetadata: unknown = provider === "sqlite" && typeof row.metadata === "string"
            ? JSON.parse(row.metadata)
            : row.metadata;
        const metadata = resolveQualifiedConnectedAccountStoredMetadata({ rowId: row.id, metadata: storedMetadata });
        const legacyMode =
            classifyQualifiedConnectedAccountLegacyAuthenticationMode({
                service: rowService,
                authenticationModeId: row.authenticationModeId,
            });
        return {
            incarnation: row.id,
            health: metadata.health,
            legacyCredentialKind: legacyMode?.credentialKind ?? metadata.kind ?? null,
            publishLegacyCredentialRevision: metadata.revisionSemantics === "revisioned"
                && (metadata.format === "v4" || (storedMetadata !== null && typeof storedMetadata === "object"
                    && "credentialRevision" in storedMetadata && typeof storedMetadata.credentialRevision === "string")),
            ...(metadata.directExportFailure ? { directExportFailure: metadata.directExportFailure } : {}),
            directExportSupport: metadata.directExportContract === null
                || metadata.contributionContractVersion === null
                ? "unsupported"
                : "supported",
            profile: QualifiedConnectedAccountProfileV4Schema.parse({
                ref,
                status: legacyMode?.support === "unsupported"
                    ? "needs_reauth"
                    : metadata.status,
                ...(legacyMode?.support !== "unsupported" && metadata.status === "needs_reauth"
                    && metadata.health?.lastRefreshFailureKind !== undefined
                    ? { statusReason: metadata.health.lastRefreshFailureKind }
                    : {}),
                ...(metadata.health?.lastRefreshFailureAt !== undefined
                    ? { lastRefreshFailureAt: metadata.health.lastRefreshFailureAt }
                    : {}),
                ...(metadata.health?.providerHttpStatus !== undefined
                    ? { providerHttpStatus: metadata.health.providerHttpStatus }
                    : {}),
                authenticationModeId:
                    projectQualifiedConnectedAccountPublicAuthenticationModeId({
                        service: rowService,
                        authenticationModeId: row.authenticationModeId,
                    }),
                revisionSemantics: metadata.revisionSemantics,
                credentialRevision: metadata.credentialRevision,
                configurationReady: row.configurationRevision !== null,
                configurationRevision: row.configurationRevision,
                kind: metadata.kind ?? legacyMode?.credentialKind ?? null,
                expiresAt: qualifiedConnectedAccountListTimestamp(row.expiresAt),
                lastUsedAt: qualifiedConnectedAccountListTimestamp(row.lastUsedAt),
                ...(metadata.health?.lastRefreshSuccessAt !== undefined
                    ? { lastRefreshSuccessAt: metadata.health.lastRefreshSuccessAt }
                    : {}),
                ...(metadata.savedSecretResourceIds.length
                    ? { savedSecretResourceIds: [...metadata.savedSecretResourceIds] }
                    : {}),
                ...metadata.presentation,
            }),
        };
    });
}

async function listQualifiedConnectedAccountsByFilterInTx(
    tx: QualifiedConnectedAccountListStorage,
    params: Readonly<{
        accountId: string;
        service?: QualifiedConnectedAccountServiceRef;
        services?: readonly QualifiedConnectedAccountServiceRef[];
        refs?: readonly QualifiedConnectedAccountRef[];
    }>,
): Promise<QualifiedConnectedAccountProfileV4[]> {
    return (await listQualifiedConnectedAccountEntriesByFilterInTx(tx, params))
        .map((entry) => entry.profile);
}

/**
 * Projects only the source-owned facts needed to offer a Connected Account as
 * a Team credential source. The immutable row id stays paired with the same
 * canonical presentation read as the ordinary Account list; no credential or
 * configuration content crosses this boundary.
 */
export async function listQualifiedConnectedAccountSourceOffersInTx(
    tx: QualifiedConnectedAccountListStorage,
    params: Readonly<{ accountId: string }>,
): Promise<Array<Readonly<{
    ref: QualifiedConnectedAccountRef;
    credentialIncarnation: string;
    label: string;
    secretLocation?: 'broker';
    authenticationModeId: string | null;
    directExportSupport: "supported" | "unsupported";
    directExportFailure?: ConnectedAccountDirectExportProjectionV1['directExportFailure'];
}>>> {
    const entries = await listQualifiedConnectedAccountEntriesByFilterInTx(
        tx,
        params,
    );
    return entries.map(({ profile, incarnation, directExportSupport, directExportFailure }) => {
        const serviceTitle = humanizeConnectedServiceIdentity(profile.ref.service.localId);
        const label = resolveConnectedAccountPrimaryNameV1({
            serviceTitle,
            displayName: profile.displayName,
            email: profile.providerIdentity?.email,
            providerAccountId: profile.providerIdentity?.accountId,
            accountId: profile.ref.accountId,
        }).name ?? serviceTitle;
        return {
            ref: profile.ref,
            credentialIncarnation: incarnation,
            authenticationModeId: profile.authenticationModeId,
            label,
            ...(profile.secretLocation === 'broker' ? { secretLocation: 'broker' as const } : {}),
            directExportSupport,
            ...(directExportFailure ? { directExportFailure } : {}),
        };
    });
}

export async function listQualifiedConnectedAccountsInTx(
    tx: QualifiedConnectedAccountListStorage,
    params: QualifiedConnectedAccountListSelection,
): Promise<QualifiedConnectedAccountProfileV4[]> {
    return await listQualifiedConnectedAccountsByFilterInTx(tx, params);
}

export async function listAllQualifiedConnectedAccountsInTx(
    tx: QualifiedConnectedAccountListStorage,
    params: Readonly<{ accountId: string }>,
): Promise<QualifiedConnectedAccountProfileV4[]> {
    return await listQualifiedConnectedAccountsByFilterInTx(tx, params);
}

/** Identify which requested services already have a credential owned by this Account. */
export async function listPresentQualifiedConnectedAccountServices(params: Readonly<{
    accountId: string;
    services: readonly QualifiedConnectedAccountServiceRef[];
}>): Promise<QualifiedConnectedAccountServiceRef[]> {
    const servicesByDigest = new Map<string, QualifiedConnectedAccountServiceRef>();
    for (const service of params.services) {
        const parsed = QualifiedConnectedAccountServiceRefSchema.safeParse(service);
        if (parsed.success) servicesByDigest.set(createQualifiedConnectedAccountServiceDigest(parsed.data), parsed.data);
    }
    const chunks = portableQueryChunks({ values: [...servicesByDigest.keys()], bindingsPerValue: 1, fixedBindings: 1 });
    if (chunks.length === 0) return [];

    return await inReadSnapshot(async tx => {
        const present: QualifiedConnectedAccountServiceRef[] = [];
        for (const chunk of chunks) {
            // The Account/service index answers existence without loading any credential profiles.
            const rows = await tx.serviceAccountToken.groupBy({
                by: ['qualifiedServiceDigest'],
                where: { accountId: params.accountId, qualifiedServiceDigest: { in: [...chunk] } },
            });
            for (const { qualifiedServiceDigest } of rows) {
                const service = servicesByDigest.get(qualifiedServiceDigest);
                if (service) present.push(service);
            }
        }
        return present;
    }, { singleStatementRead: chunks.length === 1 });
}

export async function listAllQualifiedConnectedAccountsForLegacyProjectionInTx(
    tx: QualifiedConnectedAccountListStorage,
    params: Readonly<{ accountId: string }>,
): Promise<Array<Readonly<{
    account: QualifiedConnectedAccountProfileV4;
    health: ConnectedServiceCredentialHealthV1 | null;
    legacyCredentialKind: "oauth" | "token" | null;
    publishLegacyCredentialRevision: boolean;
}>>> {
    const entries = await listQualifiedConnectedAccountEntriesByFilterInTx(tx, params);
    return entries.map(({ profile: account, health, legacyCredentialKind, publishLegacyCredentialRevision }) => ({
        account, health, legacyCredentialKind, publishLegacyCredentialRevision,
    }));
}

export async function listQualifiedConnectedAccounts(
    params: QualifiedConnectedAccountListSelection,
): Promise<QualifiedConnectedAccountProfileV4[]> {
    // This projection reads one credential-row SELECT, then maps synchronously.
    // Its statement snapshot already keeps identities and revisions coherent;
    // there is no multi-statement admission invariant that needs SSI tracking.
    return await listQualifiedConnectedAccountsInTx(db, params);
}

function withQualifiedCredentialHealthForStoredFormat(params: Readonly<{
    metadata: unknown;
    health: ConnectedServiceCredentialHealthV1;
    exportProjection?: ConnectedAccountDirectExportProjectionV1;
    assignedCredentialRevision?: string;
}>): Prisma.InputJsonValue | null {
    if (
        params.metadata
        && typeof params.metadata === "object"
        && "v" in params.metadata
        && params.metadata.v === 4
    ) {
        return withQualifiedConnectedServiceCredentialHealth(
            parseQualifiedConnectedServiceCredentialStoredMetadataV4(
                params.metadata,
            ),
            params.health,
            params.exportProjection,
        ) as unknown as Prisma.InputJsonValue;
    }
    if (isConnectedServiceCredentialMetadataV2(params.metadata)) {
        return withCredentialHealth(
            { ...normalizeConnectedServiceCredentialMetadataV2(params.metadata),
                ...(params.assignedCredentialRevision ? { credentialRevision: params.assignedCredentialRevision } : {}) },
            params.health,
        );
    }
    if (isConnectedServiceCredentialMetadataV3(params.metadata)) {
        return withCredentialHealth(
            { ...normalizeConnectedServiceCredentialMetadataV3(params.metadata),
                ...(params.assignedCredentialRevision ? { credentialRevision: params.assignedCredentialRevision } : {}) },
            params.health,
        );
    }
    return null;
}

type QualifiedCredentialHealthMutationParams = Readonly<{
    exportProjection?: ConnectedAccountDirectExportProjectionV1;
    accountId: string;
    ref: QualifiedConnectedAccountRef;
    health: ConnectedServiceCredentialHealthV1;
    expectedConfigurationRevision: string | null;
}> & (
    Readonly<{ expectedCredentialRevision: string; expectedLegacyCiphertext?: never }>
    | Readonly<{ expectedCredentialRevision: null; expectedLegacyCiphertext: string; exportProjection?: never }>
);

/** Admission and equality are shared by the read acknowledgement and fenced write. */
async function readQualifiedCredentialHealthMutationInTx(
    tx: Tx,
    canonical: QualifiedCredentialHealthMutationParams,
    phase: "observe" | "admit",
): Promise<QualifiedConnectedServiceCredentialHealthMutationResult | Readonly<{
    status: "change_required";
    current: NonNullable<Awaited<ReturnType<typeof readCurrentByQualifiedRef>>>;
    metadata: Prisma.InputJsonValue;
    credentialRevision: string;
    previousHealth: ConnectedServiceCredentialHealthV1 | null | undefined;
    exportProjectionChanged: boolean;
    assignedCredentialRevision: string | undefined;
}>> {
    const accountModeResult =
        await readEffectiveAccountEncryptionMode(
            tx,
            canonical.accountId,
        );
    if (accountModeResult.status !== "resolved") {
        return accountModeResult;
    }
    const current = await readCurrentByQualifiedRef(
        tx,
        canonical.accountId,
        canonical.ref,
    );
    if (!current) return { status: "not_found" };
    const projection = resolveQualifiedConnectedAccountStoredMetadata({
        rowId: current.id,
        metadata: current.metadata,
    });
    if (projection.revisionSemantics === "legacy_unfenced" && canonical.expectedCredentialRevision !== null) {
        return { status: "revision_required" };
    }
    const assigningRevision = canonical.expectedCredentialRevision === null
        && projection.revisionSemantics === "legacy_unfenced";
    if (assigningRevision && (((projection.format !== "legacy_v2" && projection.format !== "legacy_v3"))
        || accountModeResult.accountMode !== "e2ee" || !accountModeResult.accountScopedWriteV2At
        || canonical.health.status !== "needs_reauth" || !canonical.health.reconnectRequired)) {
        return { status: "revision_required" };
    }
    const assignedCredentialRevision = assigningRevision ? createConnectedServiceCredentialRevision() : undefined;
    const credentialRevision = projection.credentialRevision ?? assignedCredentialRevision;
    const metadata = withQualifiedCredentialHealthForStoredFormat({
        metadata: current.metadata,
        health: canonical.health,
        exportProjection: canonical.exportProjection,
        assignedCredentialRevision,
    });
    // A revisioned V4 credential with no health already presents as connected.
    const acknowledgesDefaultHealth = projection.format === "v4" && projection.health == null
        && canonical.exportProjection === undefined
        && sameStrictJsonValue(canonical.health, { v: 1, status: "connected", reconnectRequired: false });
    const unchanged = metadata !== null
        && (acknowledgesDefaultHealth || sameStrictJsonValue(metadata, current.metadata));
    // A changed observation only requests fenced admission. Validate its stored
    // envelopes there once; equal acknowledgements and refusals still validate
    // this read snapshot, and legacy CAS still needs its ciphertext comparison.
    if (phase === "admit" || assigningRevision || unchanged || metadata === null
        || canonical.expectedCredentialRevision !== projection.credentialRevision
        || canonical.expectedConfigurationRevision !== current.configurationRevision) {
        const content =
            decodeQualifiedConnectedServiceCredentialRowContent({
                accountId: canonical.accountId,
                ref: canonical.ref,
                row: current,
                isV4: projection.format === "v4",
            });
        if (!content) return { status: "unsupported_format" };
        if (!isEnvelopeModeCompatible(
            accountModeResult.accountMode,
            content,
        )) {
            return { status: "storage_mode_mismatch" };
        }
        const configuration =
            decodeQualifiedConnectedAccountConfigurationRowContent({
                accountId: canonical.accountId,
                ref: canonical.ref,
                row: current,
            });
        if (
            configuration
            && !isEnvelopeModeCompatible(
                accountModeResult.accountMode,
                configuration.configurationContent,
            )
        ) {
            return { status: "storage_mode_mismatch" };
        }
        if (
            canonical.expectedCredentialRevision
                !== projection.credentialRevision
            || (assigningRevision && (content.t !== "encrypted" || content.c !== canonical.expectedLegacyCiphertext))
        ) {
            return {
                status: "superseded",
                reason: "credential_revision_mismatch",
                credentialRevision: projection.credentialRevision,
                configurationRevision: current.configurationRevision,
            };
        }
        if (
            canonical.expectedConfigurationRevision
                !== current.configurationRevision
        ) {
            return {
                status: "superseded",
                reason: "configuration_revision_mismatch",
                credentialRevision: projection.credentialRevision,
                configurationRevision: current.configurationRevision,
            };
        }
    }
    if (!credentialRevision) return { status: "revision_required" };
    if (!metadata) return { status: "unsupported_format" };
    if (unchanged) {
        return {
            status: "written",
            credentialRevision,
            configurationRevision: current.configurationRevision,
        };
    }
    return { status: "change_required", current, metadata, credentialRevision, assignedCredentialRevision,
        previousHealth: projection.health,
        exportProjectionChanged: canonical.exportProjection !== undefined
            && (projection.directExportContract !== canonical.exportProjection.directExportContract
                || projection.contributionContractVersion !== canonical.exportProjection.contributionContractVersion
                || !sameStrictJsonValue(projection.directExportFailure ?? null, canonical.exportProjection.directExportFailure ?? null)) };
}

const CREDENTIAL_HEALTH_CLOCK_FIELDS = new Set<keyof ConnectedServiceCredentialHealthV1>([
    'lastRefreshAttemptAt', 'lastRefreshSuccessAt', 'lastRefreshFailureAt', 'lastRuntimeAuthFailureAt',
]);

function isSamePresentedCredentialHealth(
    previous: ConnectedServiceCredentialHealthV1 | null | undefined,
    next: ConnectedServiceCredentialHealthV1,
): boolean {
    if (!previous) return false;
    const keys = new Set([...Object.keys(previous), ...Object.keys(next)] as (keyof ConnectedServiceCredentialHealthV1)[]);
    for (const key of keys) {
        if (CREDENTIAL_HEALTH_CLOCK_FIELDS.has(key)) continue;
        if (previous[key] !== next[key]) return false;
    }
    return true;
}

export async function mutateQualifiedConnectedServiceCredentialHealth(
    params: QualifiedCredentialHealthMutationParams,
): Promise<QualifiedConnectedServiceCredentialHealthMutationResult> {
    const basis = {
        ref: QualifiedConnectedAccountRefSchema.parse(params.ref),
        health: ConnectedServiceCredentialHealthV1Schema.parse(params.health),
    };
    const canonical: QualifiedCredentialHealthMutationParams = params.expectedCredentialRevision === null
        ? { ...params, ...basis }
        : { ...params, ...basis, exportProjection: params.exportProjection
            && ConnectedAccountDirectExportProjectionV1Schema.parse(params.exportProjection) };
    // An equal committed observation publishes no cursor. It can acknowledge
    // that coherent snapshot without joining unrelated Account writers.
    const observed = await inReadSnapshot(tx => readQualifiedCredentialHealthMutationInTx(tx, canonical, "observe"), {
        transactionClass: "connected-account-credential-health-read",
    });
    if (observed.status !== "change_required") return observed;
    return await inTx(async (tx) => {
        const recheckAdmission = await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: canonical.accountId, intent: 'content' });
        // A real publication still admits mode, credential/configuration CAS
        // and equality after the Account fence; the earlier read grants nothing.
        const admitted = await readQualifiedCredentialHealthMutationInTx(tx, canonical, "admit");
        if (admitted.status !== "change_required") return admitted;
        const { current, metadata } = admitted;
        const write = await tx.serviceAccountToken.updateMany({
            where: {
                id: current.id,
                updatedAt: current.updatedAt,
                configurationRevision:
                    canonical.expectedConfigurationRevision,
            },
            data: {
                updatedAt: nextUpdatedAtOfSameKey(current.updatedAt),
                metadata,
            },
        });
        if (write.count !== 1) {
            const latest = await readCurrentByQualifiedRef(
                tx,
                canonical.accountId,
                canonical.ref,
            );
            if (!latest) return { status: "not_found" };
            const latestProjection =
                resolveQualifiedConnectedAccountStoredMetadata({
                    rowId: latest.id,
                    metadata: latest.metadata,
                });
            if (latestProjection.revisionSemantics === "legacy_unfenced" && canonical.expectedCredentialRevision !== null) {
                return { status: "revision_required" };
            }
            return {
                status: "superseded",
                reason: "concurrent_mutation",
                credentialRevision: latestProjection.credentialRevision,
                configurationRevision: latest.configurationRevision,
            };
        }
        await recheckAdmission();
        // Refresh clocks alone stay quiet; presented health and export support changes
        // wake the existing Account and Team source consumers.
        if (admitted.assignedCredentialRevision || admitted.exportProjectionChanged
            || !isSamePresentedCredentialHealth(admitted.previousHealth, canonical.health)) {
            await recordConnectedServiceAccountProfileChange({
                tx,
                accountId: canonical.accountId,
                service: canonical.ref.service,
                ...(admitted.previousHealth?.status === "needs_reauth" && canonical.health.status === "connected"
                    ? { connectedAccountSignIn: canonical.ref } : {}),
                reason: 'credential-health',
            });
        }
        return {
            status: "written",
            credentialRevision: admitted.credentialRevision,
            configurationRevision: current.configurationRevision,
        };
    }, { transactionClass: "connected-account-credential-health-write" });
}

type QualifiedConnectedServiceCredentialSnapshotBase = Readonly<{
    authenticationModeId: string | null;
    configurationRevision: string | null;
    content: StoredJsonContentEnvelope;
    metadata: QualifiedConnectedAccountCredentialSnapshotV4['metadata'];
    createdSavedSecretResourceIds?: string[];
    exportProjection?: ConnectedAccountDirectExportProjectionV1;
    health?: ConnectedServiceCredentialHealthV1;
}>;

type QualifiedConnectedServiceCredentialSnapshot =
    | (Extract<
        QualifiedConnectedAccountCredentialRevisionSemantics,
        Readonly<{ revisionSemantics: "revisioned" }>
    > & QualifiedConnectedServiceCredentialSnapshotBase)
    | (Extract<
        QualifiedConnectedAccountCredentialRevisionSemantics,
        Readonly<{ revisionSemantics: "legacy_unfenced" }>
    > & QualifiedConnectedServiceCredentialSnapshotBase);

export type QualifiedConnectedServiceCredentialReadResult =
    | Readonly<{
        status: "resolved";
        credential: QualifiedConnectedServiceCredentialSnapshot;
    }>
    | Readonly<{
        status: "not_found";
    }>
    | Readonly<{
        status: "unsupported_format";
    }>
    | Readonly<{
        status: "storage_mode_mismatch";
    }>;

type QualifiedConnectedServiceCredentialLegacySnapshot =
    | (Extract<
        QualifiedConnectedServiceCredentialSnapshot,
        Readonly<{ revisionSemantics: "revisioned" }>
    > & Readonly<{
        authenticationModeId: string;
        expiresAt: number | null;
    }>)
    | (Extract<
        QualifiedConnectedServiceCredentialSnapshot,
        Readonly<{ revisionSemantics: "legacy_unfenced" }>
    > & Readonly<{
        authenticationModeId: string;
        expiresAt: number | null;
    }>);

type QualifiedConnectedServiceCredentialLegacyReadResult =
    | Readonly<{
        status: "resolved";
        credential: QualifiedConnectedServiceCredentialLegacySnapshot;
    }>
    | Readonly<{
        status: "not_found";
    }>
    | Readonly<{
        status: "unsupported_format";
    }>
    | Readonly<{
        status: "storage_mode_mismatch";
    }>;

function decodeQualifiedConnectedServiceCredentialRowContent(params: Readonly<{
    accountId: string;
    ref: QualifiedConnectedAccountRef;
    row: Readonly<{
        token: Uint8Array;
        vendor: string | null;
        profileId: string | null;
        metadata: unknown;
    }>;
    isV4: boolean;
}>): StoredJsonContentEnvelope | null {
    if (params.isV4) {
        return decodeEnvelopeFromStorage({
            accountId: params.accountId,
            ref: params.ref,
            kind: "credential",
            bytes: params.row.token,
        });
    }
    try {
        return params.row.vendor && params.row.profileId
            ? decodeLegacyQualifiedConnectedAccountCredentialEnvelope({
                accountId: params.accountId,
                serviceId: params.row.vendor,
                profileId: params.row.profileId,
                token: params.row.token,
                metadata: params.row.metadata,
            })
            : null;
    } catch {
        return null;
    }
}

/** Validate the current selected inventory through the same metadata and envelope readers as a credential GET. */
export async function verifySelectedCredentialResealRevisionsInTx(
    tx: Tx,
    accountId: string,
    fence: ReadyAccountEncryptionTransitionFence,
    credentials: AccountScopedResealCompletionRequest['credentials'],
): Promise<boolean> {
    fence.assertOwner(tx, accountId);
    const revisions = new Map(credentials.map(({ ref, revision }) => [qualifiedConnectedAccountMigrationKey(ref), revision]));
    if (revisions.size !== credentials.length) return false;

    const rows = await tx.serviceAccountToken.findMany({
        where: { accountId },
        select: {
            id: true, token: true, metadata: true, vendor: true, profileId: true,
            servicePluginId: true, serviceLocalId: true, qualifiedServiceDigest: true,
            connectedAccountId: true, qualifiedIdentityDigest: true, authenticationModeId: true,
        },
    });
    for (const row of rows) {
        const ref = parseStoredQualifiedConnectedAccountRef(row);
        const metadata = resolveQualifiedConnectedAccountStoredMetadata({ rowId: row.id, metadata: row.metadata });
        const content = decodeQualifiedConnectedServiceCredentialRowContent({
            accountId, ref, row, isV4: metadata.format === 'v4',
        });
        if (!content) return false;
        if (content.t === 'plain') continue;
        // An ended sign-in has no current writer. Its encrypted row remains in the mode-switch inventory.
        if (row.authenticationModeId !== null && projectQualifiedConnectedAccountPublicAuthenticationModeId({
            service: ref.service, authenticationModeId: row.authenticationModeId,
        }) === null) continue;
        if (metadata.credentialRevision === null
            || metadata.credentialRevision !== revisions.get(qualifiedConnectedAccountMigrationKey(ref))) return false;
        const rejection = await readAccountScopedWritePolicyRejectionInTx(tx, accountId, fence, {
            kind: 'connected_service_credential', ciphertext: content.c,
        });
        if (rejection) return false;
    }
    return true;
}

async function readQualifiedConnectedServiceCredentialInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        /** Released readers cannot resolve Saved Secret references. */
        legacyReader?: true;
    }>,
): Promise<QualifiedConnectedServiceCredentialLegacyReadResult> {
    const accountModeResult =
        await readEffectiveAccountEncryptionMode(tx, params.accountId);
    if (accountModeResult.status !== "resolved") {
        return accountModeResult;
    }
    const row = await readCurrentByQualifiedRef(
        tx,
        params.accountId,
        params.ref,
    );
    if (!row) return { status: "not_found" };
    if (row.authenticationModeId === null) {
        throw new Error(
            "Qualified Connected Account is missing its establishing authentication mode",
        );
    }
    if ((row.configurationRevision === null)
        !== (row.configurationContent === null)) {
        throw new Error(
            "Qualified Connected Account configuration sidecar is incomplete",
        );
    }
    const projection =
        resolveQualifiedConnectedAccountStoredMetadata({
            rowId: row.id,
            metadata: row.metadata,
        });
    // Convert on edit: a credential converted to Saved Secret custody gives a
    // released reader its typed unsupported-format refusal, never partial bytes.
    if (params.legacyReader && projection.savedSecretResourceIds.length > 0) {
        return { status: "unsupported_format" };
    }
    const isV4 = projection.format === "v4";
    const content = decodeQualifiedConnectedServiceCredentialRowContent({
        accountId: params.accountId,
        ref: params.ref,
        row,
        isV4,
    });
    if (!content) return { status: "unsupported_format" };
    if (!isEnvelopeModeCompatible(accountModeResult.accountMode, content)) {
        return { status: "storage_mode_mismatch" };
    }
    const snapshot = {
        authenticationModeId: row.authenticationModeId,
        configurationRevision: row.configurationRevision,
        content,
        expiresAt: row.expiresAt?.getTime() ?? null,
        metadata: projection.presentation,
        ...(!params.legacyReader && projection.createdSavedSecretResourceIds ? {
            createdSavedSecretResourceIds: [...projection.createdSavedSecretResourceIds],
        } : {}),
        ...(!params.legacyReader && projection.contributionContractVersion !== null ? {
            exportProjection: { directExportContract: projection.directExportContract,
                ...(projection.directExportFailure ? { directExportFailure: projection.directExportFailure } : {}),
                contributionContractVersion: projection.contributionContractVersion },
        } : {}),
        ...(projection.health ? { health: projection.health } : {}),
    };
    const revision =
        projectQualifiedConnectedAccountCredentialRevisionSemantics(
            projection,
        );
    return revision.revisionSemantics === "revisioned"
        ? {
            status: "resolved" as const,
            credential: {
                ...snapshot,
                revisionSemantics: "revisioned" as const,
                credentialRevision: revision.credentialRevision,
            },
        }
        : {
            status: "resolved" as const,
            credential: {
                ...snapshot,
                revisionSemantics: "legacy_unfenced" as const,
                credentialRevision: null,
            },
        };
}

export type QualifiedConnectedServiceCredentialAccountEncryptionPostState =
    | Readonly<{
        status: "resolved";
        credential:
            QualifiedConnectedServiceCredentialLegacySnapshot;
        configurationContent:
            StoredJsonContentEnvelope | null;
    }>
    | Readonly<{
        status:
            | "not_found"
            | "unsupported_format"
            | "storage_mode_mismatch";
    }>;

/**
 * Canonical transaction-local credential/configuration reader for Account
 * transition replay. It opens server-sealed storage and preserves typed
 * unavailable states rather than normalizing malformed content.
 */
function decodeQualifiedCredentialPostStateFromRow(params: Readonly<{
    accountId: string;
    accountMode: "plain" | "e2ee";
    ref: QualifiedConnectedAccountRef;
    row: NonNullable<Awaited<ReturnType<typeof readCurrentByQualifiedRef>>> | undefined;
}>): QualifiedConnectedServiceCredentialAccountEncryptionPostState {
    const { accountId, accountMode, ref, row } = params;
    if (!row) return { status: "not_found" };
    if (row.authenticationModeId === null) {
        throw new Error(
            "Qualified Connected Account is missing its establishing authentication mode",
        );
    }
    if ((row.configurationRevision === null)
        !== (row.configurationContent === null)) {
        throw new Error(
            "Qualified Connected Account configuration sidecar is incomplete",
        );
    }
    const projection =
        resolveQualifiedConnectedAccountStoredMetadata({
            rowId: row.id,
            metadata: row.metadata,
        });
    const isV4 = projection.format === "v4";
    const content = decodeQualifiedConnectedServiceCredentialRowContent({
        accountId,
        ref,
        row,
        isV4,
    });
    if (!content) return { status: "unsupported_format" };
    if (!isEnvelopeModeCompatible(accountMode, content)) {
        return { status: "storage_mode_mismatch" };
    }
    const snapshot = {
        authenticationModeId: row.authenticationModeId,
        configurationRevision: row.configurationRevision,
        content,
        expiresAt: row.expiresAt?.getTime() ?? null,
        metadata: projection.presentation,
        ...(projection.createdSavedSecretResourceIds ? {
            createdSavedSecretResourceIds: [...projection.createdSavedSecretResourceIds],
        } : {}),
        ...(projection.contributionContractVersion !== null ? {
            exportProjection: {
                directExportContract: projection.directExportContract,
                ...(projection.directExportFailure ? { directExportFailure: projection.directExportFailure } : {}),
                contributionContractVersion: projection.contributionContractVersion,
            },
        } : {}),
        ...(projection.health ? { health: projection.health } : {}),
    };
    const revision =
        projectQualifiedConnectedAccountCredentialRevisionSemantics(
            projection,
        );
    const credential: QualifiedConnectedServiceCredentialLegacySnapshot =
        revision.revisionSemantics === "revisioned"
            ? {
                ...snapshot,
                revisionSemantics: "revisioned" as const,
                credentialRevision: revision.credentialRevision,
            }
            : {
                ...snapshot,
                revisionSemantics: "legacy_unfenced" as const,
                credentialRevision: null,
            };
    if (credential.configurationRevision === null) {
        return {
            status: "resolved",
            credential,
            configurationContent: null,
        };
    }
    if (row.configurationContent === null) {
        return { status: "not_found" };
    }
    try {
        const configurationContent =
            decodeEnvelopeFromStorage({
                accountId,
                ref,
                kind: "configuration",
                bytes: row.configurationContent,
            });
        if (configurationContent.t !== credential.content.t) {
            return { status: "storage_mode_mismatch" };
        }
        return {
            status: "resolved",
            credential,
            configurationContent,
        };
    } catch {
        return { status: "unsupported_format" };
    }
}

export async function readQualifiedConnectedServiceCredentialsAccountEncryptionPostStateBatchInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        refs: readonly QualifiedConnectedAccountRef[];
    }>,
): Promise<ReadonlyMap<string, QualifiedConnectedServiceCredentialAccountEncryptionPostState>> {
    const results = new Map<string, QualifiedConnectedServiceCredentialAccountEncryptionPostState>();
    if (params.refs.length === 0) return results;

    const parsedEntries = params.refs.map((rawRef) => {
        const ref = QualifiedConnectedAccountRefSchema.parse(rawRef);
        const qualifiedIdentityDigest = createQualifiedConnectedAccountIdentityDigest(ref);
        return { ref, qualifiedIdentityDigest };
    });

    const accountModeResult =
        await readEffectiveAccountEncryptionMode(tx, params.accountId);
    if (accountModeResult.status !== "resolved") {
        for (const entry of parsedEntries) {
            results.set(entry.qualifiedIdentityDigest, accountModeResult);
        }
        return results;
    }

    const uniqueByDigest = new Map<string, (typeof parsedEntries)[number]>();
    for (const entry of parsedEntries) {
        if (!uniqueByDigest.has(entry.qualifiedIdentityDigest)) {
            uniqueByDigest.set(entry.qualifiedIdentityDigest, entry);
        }
    }

    const entries = [...uniqueByDigest.values()];
    const rows = await readCurrentRowsByQualifiedRefsInTx(
        tx,
        entries.map(({ ref }) => ({ accountId: params.accountId, ref })),
        where => tx.serviceAccountToken.findMany({ where }),
        "Qualified Connected Account digest mismatch",
    );
    for (const [index, { ref, qualifiedIdentityDigest }] of entries.entries()) {
        results.set(
            qualifiedIdentityDigest,
            decodeQualifiedCredentialPostStateFromRow({
                accountId: params.accountId,
                accountMode: accountModeResult.accountMode,
                ref,
                row: rows[index] ?? undefined,
            }),
        );
    }

    return results;
}

export async function readQualifiedConnectedServiceCredentialAccountEncryptionPostStateInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<
    QualifiedConnectedServiceCredentialAccountEncryptionPostState
> {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    const digest = createQualifiedConnectedAccountIdentityDigest(ref);
    const batch = await readQualifiedConnectedServiceCredentialsAccountEncryptionPostStateBatchInTx(tx, {
        accountId: params.accountId,
        refs: [ref],
    });
    return batch.get(digest) ?? { status: "not_found" };
}

export async function readQualifiedConnectedServiceCredentialForLegacyProjection(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<QualifiedConnectedServiceCredentialLegacyReadResult> {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    return await inReadSnapshot(async (tx) =>
        await readQualifiedConnectedServiceCredentialInTx(tx, {
            accountId: params.accountId,
            ref,
            legacyReader: true,
        }));
}

export async function readQualifiedConnectedServiceCredential(params: Readonly<{
    accountId: string;
    ref: QualifiedConnectedAccountRef;
    /** Join the caller's transaction instead of opening a snapshot. */
    tx?: Tx;
}>): Promise<QualifiedConnectedServiceCredentialReadResult> {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    const read = (tx: Tx) => readQualifiedConnectedServiceCredentialInTx(tx, { accountId: params.accountId, ref });
    const result = params.tx ? await read(params.tx) : await inReadSnapshot(read);
    if (result.status === "storage_mode_mismatch") {
        return { status: "storage_mode_mismatch" };
    }
    if (result.status === "not_found") return { status: "not_found" };
    if (result.status === "unsupported_format") {
        return { status: "unsupported_format" };
    }
    const credential = result.credential;
    const authenticationModeId =
        projectQualifiedConnectedAccountPublicAuthenticationModeId({
            service: ref.service,
            authenticationModeId: credential.authenticationModeId,
        });
    const health = authenticationModeId === null
        ? { ...credential.health, v: 1 as const, status: "needs_reauth" as const, reconnectRequired: true }
        : credential.health;
    return credential.revisionSemantics === "revisioned"
        ? {
            status: "resolved" as const,
            credential: {
                revisionSemantics: "revisioned" as const,
                credentialRevision: credential.credentialRevision,
                authenticationModeId,
                configurationRevision: credential.configurationRevision,
                content: credential.content,
                metadata: credential.metadata,
                ...(credential.createdSavedSecretResourceIds ? { createdSavedSecretResourceIds: credential.createdSavedSecretResourceIds } : {}),
                ...(credential.exportProjection ? { exportProjection: credential.exportProjection } : {}),
                ...(health ? { health } : {}),
            },
        }
        : {
            status: "resolved" as const,
            credential: {
                revisionSemantics: "legacy_unfenced" as const,
                credentialRevision: null,
                authenticationModeId,
                configurationRevision: credential.configurationRevision,
                content: credential.content,
                metadata: credential.metadata,
                ...(credential.exportProjection ? { exportProjection: credential.exportProjection } : {}),
                ...(health ? { health } : {}),
            },
        };
}

export function deleteQualifiedConnectedServiceCredential(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        expectedCredentialRevision: string;
        cleanupGroupReferences: boolean;
        emergencyRevoke?: boolean;
        reviewOnly?: boolean;
        managedResourceDispositions?: readonly ManagedResourceDispositionV1[];
    }>,
): Promise<QualifiedConnectedServiceCredentialDeleteResult>;
export function deleteQualifiedConnectedServiceCredential(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        expectedCredentialRevision?: string;
        expectedStorageMode: "plain" | "sealed";
        cleanupGroupReferences: boolean;
        emergencyRevoke?: boolean;
        reviewOnly?: false;
        managedResourceDispositions?: readonly ManagedResourceDispositionV1[];
    }>,
): Promise<QualifiedConnectedServiceCredentialDeleteStorageResult>;
export async function deleteQualifiedConnectedServiceCredential(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        expectedCredentialRevision?: string;
        expectedStorageMode?: "plain" | "sealed";
        cleanupGroupReferences: boolean;
        emergencyRevoke?: boolean;
        reviewOnly?: boolean;
        managedResourceDispositions?: readonly ManagedResourceDispositionV1[];
    }>,
): Promise<QualifiedConnectedServiceCredentialDeleteResult> {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    try {
        return await inTx(async (tx) => {
            const recheckAdmission = await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'exclusive' });
            // Fence before the first credential/dependency read. This shares
            // the Account-mode and managed-resource publication boundary;
            // ordinary Account cursor traffic must not invalidate deletion.
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, params.accountId, "exclusive");
            if (fence.status === "account_not_found") return { status: "not_found" };
            if (fence.status === "account_inconsistent") return { status: "storage_mode_mismatch" };
            const accountMode = fence.account.currentness.encryptionMode;
            const current = await readCurrentByQualifiedRef(
                tx,
                params.accountId,
                ref,
            );
            if (!current) return { status: "not_found" };
            const projection =
                resolveQualifiedConnectedAccountStoredMetadata({
                    rowId: current.id,
                    metadata: current.metadata,
                });
            const credentialRevision = projection.credentialRevision;
            if (credentialRevision === null) {
                return { status: "revision_required" };
            }
            if (
                params.expectedCredentialRevision !== undefined
                && credentialRevision
                    !== params.expectedCredentialRevision
            ) {
                return {
                    status: "superseded",
                    credentialRevision,
                    configurationRevision:
                        current.configurationRevision,
                };
            }
            const memberships =
                await tx.connectedServiceAuthGroupMember.findMany({
                where: {
                    accountId: params.accountId,
                    credentialId: current.id,
                },
                select: {
                    groupDbId: true,
                    enabled: true,
                    credential: {
                        select: { connectedAccountId: true },
                    },
                    group: {
                        select: {
                            vendor: true,
                            activeConnectedAccountId: true,
                            stateJson: true,
                            generation: true,
                            runtimeStateRevision: true,
                            members: {
                                where: {
                                    enabled: true,
                                    OR: [{ credentialId: { not: current.id } }, { teamCredentialResourceId: { not: null } }],
                                },
                                orderBy: [
                                    { priority: "asc" },
                                    { createdAt: "asc" },
                                    { id: "asc" },
                                ],
                                take: 1,
                                select: {
                                    id: true,
                                    teamCredentialResourceId: true,
                                    credential: {
                                        select: {
                                            connectedAccountId: true,
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            });
            if (
                memberships.length > 0
                && !params.cleanupGroupReferences
                && !params.emergencyRevoke
            ) {
                return { status: "referenced" };
            }
            if (!params.emergencyRevoke) {
                const resources = await readManagedResourceDependenciesInTx(tx, { kind: "connected-account", accountId: params.accountId, ref });
                if (!acceptsManagedResourceDispositions(resources, params.managedResourceDispositions)) return { status: "managed_resources_review_required", resources };
            }
            const content =
                decodeQualifiedConnectedServiceCredentialRowContent({
                    accountId: params.accountId,
                    ref,
                    row: current,
                    isV4: projection.format === "v4",
                });
            if (
                !content
                || !isEnvelopeModeCompatible(
                    accountMode,
                    content,
                )
            ) {
                return { status: "storage_mode_mismatch" };
            }
            if (params.expectedStorageMode !== undefined) {
                if (
                    (accountMode === "plain")
                    !== (params.expectedStorageMode === "plain")
                ) {
                    return { status: "storage_mode_mismatch" };
                }
            }
            if (params.reviewOnly) return { status: "ready" };

            let deleted = await tx.serviceAccountToken.deleteMany({
                where: {
                    id: current.id,
                    updatedAt: current.updatedAt,
                },
            });
            if (deleted.count !== 1) {
                let latest = await readCurrentByQualifiedRef(
                    tx,
                    params.accountId,
                    ref,
                );
                const latestCredentialRevision = latest
                    ? resolveQualifiedConnectedAccountCredentialRevision({
                        rowId: latest.id,
                        metadata: latest.metadata,
                    })
                    : null;
                // Health and lease bookkeeping preserve the public credential
                // and configuration revisions while advancing updatedAt.
                // Retry that hidden-CAS loss once, without admitting a changed
                // credential or configuration generation.
                if (
                    params.expectedCredentialRevision !== undefined
                    && latest?.id === current.id
                    && latestCredentialRevision
                        === params.expectedCredentialRevision
                    && latest.configurationRevision
                        === current.configurationRevision
                ) {
                    deleted = await tx.serviceAccountToken.deleteMany({
                        where: {
                            id: latest.id,
                            updatedAt: latest.updatedAt,
                        },
                    });
                    if (deleted.count !== 1) {
                        latest = await readCurrentByQualifiedRef(
                            tx,
                            params.accountId,
                            ref,
                        );
                    }
                }
                if (deleted.count !== 1) {
                    return {
                        status: "superseded",
                        credentialRevision: latest
                            ? resolveQualifiedConnectedAccountCredentialRevision({
                                rowId: latest.id,
                                metadata: latest.metadata,
                            })
                            : null,
                        configurationRevision:
                            latest?.configurationRevision ?? null,
                    };
                }
            }

            await withdrawHomeCloudCredentialCopiesInTx(tx, { ownerAccountId: params.accountId, ref });
            await withdrawSessionConnectedAccountLoanInTx(tx, { accountId: params.accountId, ref });
            await recheckAdmission();
            if (memberships.length > 0) {
                const groups = new Map<
                    string,
                    {
                        vendor: string | null;
                        activeConnectedAccountId: string | null;
                        fallback: { connectedAccountId: string } | { memberKey: string } | null;
                        generation: number;
                        runtimeStateRevision: number;
                        stateJson: string | null;
                    }
                >();
                for (const membership of memberships) {
                    if (groups.has(membership.groupDbId)) continue;
                    const successor = membership.group.members[0];
                    groups.set(membership.groupDbId, {
                        vendor: membership.group.vendor,
                        activeConnectedAccountId:
                            membership.group.activeConnectedAccountId,
                        fallback: successor?.teamCredentialResourceId
                            ? { memberKey: successor.id }
                            : successor?.credential ? { connectedAccountId: successor.credential.connectedAccountId } : null,
                        generation: membership.group.generation,
                        runtimeStateRevision:
                            membership.group.runtimeStateRevision,
                        stateJson: membership.group.stateJson,
                    });
                }
                const groupUpdates: QualifiedAuthGroupCasUpdate[] = [];
                for (const [groupDbId, group] of groups) {
                    const wasActive =
                        group.activeConnectedAccountId === ref.accountId;
                    groupUpdates.push({
                        id: groupDbId,
                        generation: group.generation,
                        runtimeStateRevision: group.runtimeStateRevision,
                        activeData: wasActive
                            ? encodeQualifiedGroupActiveMemberData({
                                currentStateJson: group.stateJson,
                                previous: { connectedAccountId: ref.accountId },
                                next: group.fallback,
                                legacyProfileId: group.vendor !== null && group.fallback && "connectedAccountId" in group.fallback
                                    ? group.fallback.connectedAccountId : null,
                            })
                            : undefined,
                    });
                }
                await applyQualifiedAuthGroupCasUpdatesInTx(tx, {
                    updates: groupUpdates,
                });
            }
            await recordConnectedServiceAccountProfileChange({
                tx,
                accountId: params.accountId,
                service: ref.service,
                reason: 'credential-delete',
            });
            return { status: "deleted" };
        }, { transactionClass: "connected-account-credential-delete" });
    } catch (error) {
        if (!(error instanceof QualifiedCredentialGroupCasConflictError)) {
            throw error;
        }
        const latest = await inTx(async (tx) =>
            await readCurrentByQualifiedRef(
                tx,
                params.accountId,
                ref,
            ));
        return {
            status: "superseded",
            credentialRevision: latest
                ? resolveQualifiedConnectedAccountCredentialRevision({
                    rowId: latest.id,
                    metadata: latest.metadata,
                })
                : null,
                configurationRevision:
                    latest?.configurationRevision ?? null,
        };
    }
}

export async function deleteQualifiedConnectedServiceCredentialForStorageMode(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        expectedStorageMode: "plain" | "sealed";
        expectedCredentialRevision?: string;
        cleanupGroupReferences: boolean;
    }>,
): Promise<QualifiedConnectedServiceCredentialDeleteStorageResult> {
    if (params.expectedCredentialRevision === undefined) {
        return { status: "revision_required" };
    }
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    return await deleteQualifiedConnectedServiceCredential({
        accountId: params.accountId,
        ref,
        expectedStorageMode: params.expectedStorageMode,
        ...(params.expectedCredentialRevision !== undefined
            ? {
                expectedCredentialRevision:
                    params.expectedCredentialRevision,
            }
            : {}),
        cleanupGroupReferences: params.cleanupGroupReferences,
    });
}

export async function acquireQualifiedConnectedServiceRefreshLease(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        expectedCredentialRevision?: string;
        ownerId: string;
        ttlMs: number;
        now?: Date;
    }>,
): Promise<QualifiedConnectedServiceRefreshLeaseResult> {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    const ownerId = params.ownerId.trim();
    if (!ownerId) throw new Error("Refresh lease owner id is required");
    const now = params.now ?? new Date();
    const leaseUntil = new Date(now.getTime() + params.ttlMs);
    return await inTx(async (tx) => {
        const current = await readCurrentByQualifiedRef(
            tx,
            params.accountId,
            ref,
        );
        if (!current) return { status: "not_found" };
        const credentialRevision =
            resolveQualifiedConnectedAccountCredentialRevision({
                rowId: current.id,
                metadata: current.metadata,
            });
        if (credentialRevision === null) {
            return { status: "revision_required" };
        }
        if (
            params.expectedCredentialRevision !== undefined
            && params.expectedCredentialRevision !== credentialRevision
        ) {
            return {
                status: "resolved",
                acquired: false,
                leaseUntil:
                    current.refreshLeaseExpiresAt?.getTime()
                    ?? now.getTime(),
                ownerId,
                credentialRevision,
            };
        }
        const canAcquire =
            current.refreshLeaseExpiresAt === null
            || current.refreshLeaseExpiresAt.getTime() <= now.getTime()
            || current.refreshLeaseOwnerMachineId === ownerId;
        if (!canAcquire) {
            return {
                status: "resolved",
                acquired: false,
                leaseUntil:
                    current.refreshLeaseExpiresAt?.getTime()
                    ?? now.getTime(),
                ownerId,
                credentialRevision,
            };
        }
        const write = await tx.serviceAccountToken.updateMany({
            where: {
                id: current.id,
                updatedAt: current.updatedAt,
                OR: [
                    { refreshLeaseExpiresAt: null },
                    { refreshLeaseExpiresAt: { lte: now } },
                    { refreshLeaseOwnerMachineId: ownerId },
                ],
            },
            data: {
                updatedAt: nextUpdatedAtOfSameKey(current.updatedAt),
                refreshLeaseOwnerMachineId: ownerId,
                refreshLeaseExpiresAt: leaseUntil,
            },
        });
        if (write.count !== 1) {
            const latest = await readCurrentByQualifiedRef(
                tx,
                params.accountId,
                ref,
            );
            if (!latest) return { status: "not_found" };
            const latestCredentialRevision =
                resolveQualifiedConnectedAccountCredentialRevision({
                    rowId: latest.id,
                    metadata: latest.metadata,
                });
            if (latestCredentialRevision === null) {
                return { status: "revision_required" };
            }
            return {
                status: "resolved",
                acquired: false,
                leaseUntil:
                    latest.refreshLeaseExpiresAt?.getTime()
                    ?? now.getTime(),
                ownerId,
                credentialRevision: latestCredentialRevision,
            };
        }
        return {
            status: "resolved",
            acquired: true,
            leaseUntil: leaseUntil.getTime(),
            ownerId,
            credentialRevision,
        };
    });
}
