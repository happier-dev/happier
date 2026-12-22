import { createHash } from "node:crypto";
import { buildConnectedServicesAccountChangeV1, buildProviderAccountUsageRefreshChangeV1 } from '@happier-dev/protocol/changes';
import { acquireAccountChangePublicationLocksInTx, markAccountChanged } from '@/app/changes/markAccountChanged';

import { isProviderAccountUsageIdentityMatch, isProviderAccountUsageOrganizationContextMatch } from '@happier-dev/protocol/connect/accountUsage';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema, ProviderAccountUsageRecordKeyV1Schema, type ProviderAccountUsageRecordKeyV1 } from '@happier-dev/protocol/connect/account-usage-primitives';
import { buildQualifiedConnectedAccountLocalSubjectId, QualifiedConnectedAccountRefSchema, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4, type QualifiedConnectedServiceUsageSourceResolutionV4, type QualifiedConnectedServiceUsageSourceV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedServiceUsageSourceV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { isAccountScopedBlobCiphertextForKind } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import type { ProviderAccountUsagePageProjectionWriteV1Schema } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { readProviderAccountUsagePageProjection, readProviderAccountUsagePageProjectionsBatch, writeProviderAccountUsagePageProjection } from '../providerAccountUsage/pageProjectionStorage';
import { daySummaryContentMatches, readProviderAccountUsageDaySummaries, readProviderAccountUsageDaySummariesBatch, writeProviderAccountUsageDaySummary,
    type ProviderAccountUsageDaySummaryBatchQueryInput } from '../providerAccountUsage/daySummaryStorage';
import { publishUsageRecordChange } from '../providerAccountUsage/publishUsageRecordChange';
import { type ProviderAccountUsageDaySummaryBatchQueryV1, type ProviderAccountUsageDaySummaryReadV1Schema,
    type ProviderAccountUsageDaySummaryWriteV1Schema, type StoredProviderAccountUsageDaySummaryV1 } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { type ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import { type ConnectedServiceQuotaSnapshotV1, type SealedConnectedServiceQuotaSnapshotV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { isConnectedServiceUsageProviderCompatible } from "@happier-dev/agents";

import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { areAccountScopedWritesAllowedForFencedRow, type AccountScopedWrite } from "@/app/encryption/accountScopedWritePolicy";
import { db } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { prismaRuntime } from "@/storage/prisma";
import {
    buildProviderAccountUsageRecordRawSelectColumns,
    captureRawProviderAccountUsageRecordRow,
    type CapturedProviderAccountUsageRecord,
    deleteProviderAccountUsageRecord,
    deleteProviderAccountUsageRecordsForAccount,
    parseRawProviderAccountUsageRecordRow,
    readProviderAccountUsageHistoryPageRows,
    readProviderAccountUsageHistoryWitnessRow,
    parseProviderAccountUsageHistoryEntry,
    projectSealedProviderAccountUsageContentV4,
    requestProviderAccountUsageRefresh,
    usageJsonTextSql,
} from "../providerAccountUsage/recordStorage";
import { usageObservedAtMs, usageSqlName as sqlName } from "../providerAccountUsage/storageSql";
import {
    writeProviderAccountUsageRecordWithPolicy,
    type ProviderAccountUsageWritePolicyParams,
} from "../providerAccountUsage/routeWritePolicy";
import {
    ConnectedServiceUsageSourceBindingError,
    ConnectedServiceUsageSourceOwnershipError,
    ProviderAccountUsagePayloadInvariantError,
    type ProviderAccountUsageSourceLinkOutcome,
    type StoredProviderAccountUsageRecord,
} from "../providerAccountUsage/types";
import {
    resolveQualifiedConnectedAccountStoredMetadata,
} from "./credentialStoredMetadataAdapter";
import { deleteReleasedConnectedServiceQuotaSnapshotInStorage } from "./legacyQuotaSnapshotCompatibility";
import { parseQualifiedProviderAccountUsageHistoryEntries } from './usageHistoryStream';
import {
    clearQualifiedUsageOwnershipRefusal,
    readQualifiedUsageOwnershipRefusal,
    rememberQualifiedUsageOwnershipRefusal,
    type QualifiedConnectedAccountUsageOwnershipRefusal,
} from './usageOwnershipRefusal';
import {
    createQualifiedConnectedAccountGroupDigest,
    createQualifiedConnectedAccountIdentityDigest,
    parseStoredQualifiedConnectedAccountGroupRef,
    parseStoredQualifiedConnectedAccountRef,
    resolveLegacyQualifiedConnectedAccountService,
    resolveLegacyServiceIdForQualifiedConnectedAccountService,
} from "./identity";

import { readQualifiedConnectedAccountQuotaBatchRows, type RawAdmittedUsageRow } from './quotaBatchRead';

type QualifiedUsageStorage = Pick<
    Tx,
    | "account"
    | "serviceAccountToken"
    | "connectedServiceAuthGroup"
    | "connectedServiceAuthGroupMember"
    | "connectedServiceUsageSource"
    | "qualifiedConnectedAccountUsageRefusal"
    | "providerAccountUsageRecord"
    | "serviceAccountQuotaSnapshot"
    | "$queryRaw"
>;

export class QualifiedConnectedAccountUsageBasisError extends Error {
    readonly reason:
        | "credential_revision_mismatch"
        | "configuration_revision_mismatch"
        | "concurrent_mutation";
    readonly credentialRevision: string | null;
    readonly configurationRevision: string | null;

    constructor(params: Readonly<{
        reason:
            | "credential_revision_mismatch"
            | "configuration_revision_mismatch"
            | "concurrent_mutation";
        credentialRevision: string | null;
        configurationRevision: string | null;
    }>) {
        super(params.reason);
        this.name = "QualifiedConnectedAccountUsageBasisError";
        this.reason = params.reason;
        this.credentialRevision = params.credentialRevision;
        this.configurationRevision = params.configurationRevision;
    }
}

function buildQualifiedUsageSourceKey(
    source: QualifiedConnectedServiceUsageSourceV4,
): string {
    const tuple = source.bindingKind === "group_member"
        ? [
            "qualified-group",
            source.ref.service.pluginId,
            source.ref.service.localId,
            source.ref.accountId,
            source.groupId,
            source.groupGeneration ?? "current",
        ]
        : [
            "qualified-account",
            source.ref.service.pluginId,
            source.ref.service.localId,
            source.ref.accountId,
        ];
    return `qcsus_v4_${createHash("sha256")
        .update(JSON.stringify(tuple))
        .digest("base64url")}`;
}

function qualifiedConnectedAccountRefsEqual(
    left: QualifiedConnectedAccountRef,
    right: QualifiedConnectedAccountRef,
): boolean {
    return left.service.pluginId === right.service.pluginId
        && left.service.localId === right.service.localId
        && left.accountId === right.accountId;
}

function parseStoredQualifiedUsageAccountRef(
    row: Readonly<{
        accountId: string;
        servicePluginId: string;
        serviceLocalId: string;
        qualifiedServiceDigest: string;
        connectedAccountId: string;
        qualifiedIdentityDigest: string;
        credentialId: string;
        credential: Readonly<{
            id: string;
            accountId: string;
            servicePluginId: string;
            serviceLocalId: string;
            qualifiedServiceDigest: string;
            connectedAccountId: string;
            qualifiedIdentityDigest: string;
        }>;
    }>,
): QualifiedConnectedAccountRef {
    try {
        const sourceRef =
            parseStoredQualifiedConnectedAccountRef(row);
        const credentialRef =
            parseStoredQualifiedConnectedAccountRef(
                row.credential,
            );
        if (
            row.accountId !== row.credential.accountId
            || row.credentialId !== row.credential.id
            || row.qualifiedServiceDigest
                !== row.credential.qualifiedServiceDigest
            || row.qualifiedIdentityDigest
                !== row.credential.qualifiedIdentityDigest
            || !qualifiedConnectedAccountRefsEqual(
                sourceRef,
                credentialRef,
            )
        ) {
            throw new Error("usage source credential mismatch");
        }
        return sourceRef;
    } catch {
        throw new ConnectedServiceUsageSourceBindingError(
            "Stored qualified Connected Account usage identity mismatch",
        );
    }
}

async function resolveQualifiedCredential(
    tx: QualifiedUsageStorage,
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        allowLegacyUnfencedCredential?: boolean;
    }>,
) {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    const qualifiedIdentityDigest =
        createQualifiedConnectedAccountIdentityDigest(ref);
    const credential = await tx.serviceAccountToken.findUnique({
        where: {
            accountId_qualifiedIdentityDigest: {
                accountId: params.accountId,
                qualifiedIdentityDigest,
            },
        },
    });
    return resolveQualifiedCredentialRow(credential, params);
}

function resolveQualifiedCredentialRow<T extends Readonly<{
    id: string; accountId: string; servicePluginId: string; serviceLocalId: string;
    qualifiedServiceDigest: string; connectedAccountId: string; qualifiedIdentityDigest: string; metadata: unknown;
}>>(credential: T | null, params: Readonly<{
    ref: QualifiedConnectedAccountRef; allowLegacyUnfencedCredential?: boolean;
}>) {
    const ref = params.ref;
    const qualifiedIdentityDigest = createQualifiedConnectedAccountIdentityDigest(ref);
    if (!credential) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account binding does not exist",
            "unavailable",
        );
    }
    let storedRef: QualifiedConnectedAccountRef;
    try {
        storedRef =
            parseStoredQualifiedConnectedAccountRef(credential);
    } catch {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account binding identity mismatch",
        );
    }
    if (
        !qualifiedConnectedAccountRefsEqual(storedRef, ref)
        || credential.qualifiedIdentityDigest
            !== qualifiedIdentityDigest
    ) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account binding identity mismatch",
        );
    }
    const metadata = resolveQualifiedConnectedAccountStoredMetadata({
        rowId: credential.id,
        metadata: credential.metadata,
    });
    if (
        metadata.revisionSemantics === "legacy_unfenced"
        && !params.allowLegacyUnfencedCredential
    ) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account usage requires a revisioned credential",
            "unavailable",
        );
    }
    return {
        credential,
        providerAccountId:
            metadata.presentation.providerIdentity?.accountId ?? null,
        providerOrganizationId:
            metadata.presentation.providerIdentity?.organizationId ?? null,
    };
}

async function resolveQualifiedUsageBinding(
    tx: QualifiedUsageStorage,
    params: Readonly<{
        accountId: string;
        source: QualifiedConnectedServiceUsageSourceV4;
        allowLegacyUnfencedCredential?: boolean;
        expectedBasis?: QualifiedUsageWriteBasis;
    }>,
) {
    const source =
        QualifiedConnectedServiceUsageSourceV4Schema.parse(params.source);
    const binding = await resolveQualifiedCredential(tx, {
        accountId: params.accountId,
        ref: source.ref,
        allowLegacyUnfencedCredential:
            params.allowLegacyUnfencedCredential,
    });
    if (params.expectedBasis) assertQualifiedUsageWriteBasis(binding.credential, params.expectedBasis);
    if (source.bindingKind !== "group_member") return { source, ...binding };
    const groupGeneration = await resolveQualifiedUsageGroupGeneration(tx, {
        accountId: params.accountId, source, credential: binding.credential,
    });
    return { source: { ...source, groupGeneration }, ...binding };
}

type QualifiedUsageGroupRow = Readonly<{
    id: string;
    accountId: string;
    servicePluginId: string;
    serviceLocalId: string;
    generation: number;
    qualifiedServiceDigest: string;
    qualifiedGroupDigest: string;
    groupId: string;
}>;

type QualifiedUsageGroupMemberRow = Readonly<{
    accountId: string;
    credentialId: string | null;
    qualifiedServiceDigest: string;
    qualifiedGroupDigest: string;
    qualifiedIdentityDigest: string | null;
    enabled: boolean;
    updatedAt: Date;
}>;

type QualifiedUsageGroupCredentialRef = Readonly<{
    id: string;
    qualifiedServiceDigest: string;
    qualifiedIdentityDigest: string;
}>;

function assertQualifiedUsageGroupRow(
    group: QualifiedUsageGroupRow | null,
    params: Readonly<{
        accountId: string;
        source: Extract<QualifiedConnectedServiceUsageSourceV4, { bindingKind: "group_member" }>;
        credential: QualifiedUsageGroupCredentialRef;
        qualifiedGroupDigest: string;
    }>,
): QualifiedUsageGroupRow {
    if (!group) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account group binding does not exist",
            "unavailable",
        );
    }
    try {
        const storedGroupRef =
            parseStoredQualifiedConnectedAccountGroupRef(group);
        if (
            group.accountId !== params.accountId
            || storedGroupRef.service.pluginId
                !== params.source.ref.service.pluginId
            || storedGroupRef.service.localId
                !== params.source.ref.service.localId
            || storedGroupRef.groupId !== params.source.groupId
            || group.qualifiedServiceDigest
                !== params.credential.qualifiedServiceDigest
            || group.qualifiedGroupDigest
                !== params.qualifiedGroupDigest
        ) {
            throw new Error("group binding mismatch");
        }
    } catch {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account group binding identity mismatch",
        );
    }
    return group;
}

function assertQualifiedUsageGroupMemberRow(
    member: QualifiedUsageGroupMemberRow | null,
    params: Readonly<{
        accountId: string;
        group: QualifiedUsageGroupRow;
        credential: QualifiedUsageGroupCredentialRef;
    }>,
): QualifiedUsageGroupMemberRow {
    if (!member) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account group member is unavailable",
            "unavailable",
        );
    }
    if (
        member.accountId !== params.accountId
        || member.credentialId
            !== params.credential.id
        || member.qualifiedServiceDigest
            !== params.group.qualifiedServiceDigest
        || member.qualifiedGroupDigest
            !== params.group.qualifiedGroupDigest
        || member.qualifiedIdentityDigest
            !== params.credential.qualifiedIdentityDigest
    ) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account group member identity mismatch",
        );
    }
    if (!member.enabled) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account group member is unavailable",
            "unavailable",
        );
    }
    return member;
}

function assertQualifiedUsageGroupGeneration(
    source: Extract<QualifiedConnectedServiceUsageSourceV4, { bindingKind: "group_member" }>,
    admittedGeneration: number,
): number {
    if (
        source.groupGeneration !== undefined
        && source.groupGeneration !== admittedGeneration
    ) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Qualified Connected Account group generation is stale",
            "unavailable",
        );
    }
    return source.groupGeneration ?? admittedGeneration;
}

async function resolveQualifiedUsageGroupGeneration(
    tx: QualifiedUsageStorage,
    params: Readonly<{
        accountId: string;
        source: Extract<QualifiedConnectedServiceUsageSourceV4, { bindingKind: "group_member" }>;
        credential: QualifiedUsageCredential;
        fenceGroupMembership?: true;
    }>,
): Promise<number> {
    const { source, credential } = params;
    const qualifiedGroupDigest =
        createQualifiedConnectedAccountGroupDigest({
            service: source.ref.service,
            groupId: source.groupId,
        });
    const group = assertQualifiedUsageGroupRow(
        await tx.connectedServiceAuthGroup.findUnique({
            where: {
                accountId_qualifiedGroupDigest: {
                    accountId: params.accountId,
                    qualifiedGroupDigest,
                },
            },
            select: {
                id: true,
                accountId: true,
                servicePluginId: true,
                serviceLocalId: true,
                generation: true,
                qualifiedServiceDigest: true,
                qualifiedGroupDigest: true,
                groupId: true,
            },
        }),
        {
            accountId: params.accountId,
            source,
            credential,
            qualifiedGroupDigest,
        },
    );
    const member = assertQualifiedUsageGroupMemberRow(
        await tx.connectedServiceAuthGroupMember.findUnique({
            where: {
                groupDbId_credentialId: {
                    groupDbId: group.id,
                    credentialId: credential.id,
                },
            },
            select: {
                accountId: true,
                credentialId: true,
                qualifiedServiceDigest: true,
                qualifiedGroupDigest: true,
                qualifiedIdentityDigest: true,
                enabled: true,
                updatedAt: true,
            },
        }),
        {
            accountId: params.accountId,
            group,
            credential,
        },
    );
    let admittedGeneration = group.generation;
    if (params.fenceGroupMembership) {
        const fenced = await tx.connectedServiceAuthGroupMember.updateMany({
            where: {
                groupDbId: group.id,
                credentialId: credential.id,
                accountId: params.accountId,
                enabled: true,
                updatedAt: member.updatedAt,
            },
            // Like credential admission, retain the tuple lock without
            // changing metadata. Lifecycle removal waits for source insertion
            // and then removes its committed sources in its current statement view.
            data: { updatedAt: member.updatedAt },
        });
        if (fenced.count !== 1) {
            throw new ConnectedServiceUsageSourceBindingError(
                "Qualified Connected Account group member is unavailable",
                "unavailable",
            );
        }
        const currentGroup = await tx.connectedServiceAuthGroup.findUnique({
            where: { id: group.id }, select: { generation: true },
        });
        if (!currentGroup) {
            throw new ConnectedServiceUsageSourceBindingError(
                "Qualified Connected Account group binding does not exist",
                "unavailable",
            );
        }
        admittedGeneration = currentGroup.generation;
    }
    return assertQualifiedUsageGroupGeneration(source, admittedGeneration);
}

function assertQualifiedUsageOwnership(params: Readonly<{
    ref: QualifiedConnectedAccountRef;
    providerAccountId: string | null;
    providerOrganizationId: string | null;
    recordProviderId: ProviderAccountUsageRecordKeyV1["providerId"];
    recordAccountSubjectId: string;
    recordSubjectKind: string;
    recordQuotaScope: string;
    recordQuotaScopeId: string | null;
}>): void {
    // An identity-free provider sample belongs only to this exact connected Account.
    // It proves no provider-global ownership and cannot be shared. Its organization
    // scope, if any, must be the one stored on this Account's own credential; the
    // protocol identity match decides that (an account naming only its organization,
    // such as a Vercel team token, owns identity-free usage of exactly that team).
    if (params.providerAccountId === null && params.recordSubjectKind === 'unknown'
        && (params.recordQuotaScope === 'account' ? params.recordQuotaScopeId === null : params.recordQuotaScope === 'organization')
        && params.recordAccountSubjectId === buildQualifiedConnectedAccountLocalSubjectId(params.ref)
        && isProviderAccountUsageIdentityMatch({
            providerId: params.recordProviderId,
            accountSubjectId: params.recordAccountSubjectId,
            subjectKind: 'unknown',
            quotaScope: ProviderAccountUsageRecordKeyV1Schema.shape.quotaScope.parse(params.recordQuotaScope),
            ...(params.recordQuotaScopeId ? { quotaScopeId: params.recordQuotaScopeId } : {}),
        }, { providerAccountId: null, providerOrganizationId: params.providerOrganizationId })) return;
    if (
        params.providerAccountId === null
        || params.recordSubjectKind !== "account"
    ) {
        throw new ConnectedServiceUsageSourceOwnershipError(
            "Qualified Connected Account ownership is unproven",
            "unproven",
        );
    }
    if (params.providerAccountId !== params.recordAccountSubjectId) {
        throw new ConnectedServiceUsageSourceOwnershipError(
            "Qualified Connected Account does not match provider usage account",
            "mismatch",
        );
    }
    if ((params.providerOrganizationId !== null || params.recordQuotaScope === 'organization')
        && !isProviderAccountUsageOrganizationContextMatch({
        accountSubjectId: params.recordAccountSubjectId,
        subjectKind: params.recordSubjectKind,
        quotaScope: ProviderAccountUsageRecordKeyV1Schema.shape.quotaScope.parse(params.recordQuotaScope),
        ...(params.recordQuotaScopeId ? { quotaScopeId: params.recordQuotaScopeId } : {}),
    }, { providerAccountId: params.providerAccountId, providerOrganizationId: params.providerOrganizationId })) {
        throw new ConnectedServiceUsageSourceOwnershipError(
            'Qualified Connected Account does not match the provider usage organization context',
            params.providerOrganizationId !== null ? 'mismatch' : 'unproven',
        );
    }
}

function mapQualifiedSourceRow(row: Readonly<{
    accountId: string;
    servicePluginId: string;
    serviceLocalId: string;
    qualifiedServiceDigest: string;
    connectedAccountId: string;
    qualifiedIdentityDigest: string;
    credentialId: string;
    bindingKind: string;
    groupId: string | null;
    groupGeneration: number | null;
    credential: Readonly<{
        id: string;
        accountId: string;
        servicePluginId: string;
        serviceLocalId: string;
        qualifiedServiceDigest: string;
        connectedAccountId: string;
        qualifiedIdentityDigest: string;
    }>;
}>): QualifiedConnectedServiceUsageSourceV4 {
    if (
        row.bindingKind !== "account"
        && row.bindingKind !== "profile"
        && row.bindingKind !== "group_member"
    ) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Stored qualified Connected Account usage source has an invalid binding kind",
        );
    }
    const ref = parseStoredQualifiedUsageAccountRef(row);
    try {
        return QualifiedConnectedServiceUsageSourceV4Schema.parse({
            ref,
            bindingKind:
                row.bindingKind === "group_member"
                    ? "group_member"
                    : "account",
            ...(row.bindingKind === "group_member" && row.groupId
                ? {
                    groupId: row.groupId,
                    ...(row.groupGeneration !== null
                        ? { groupGeneration: row.groupGeneration }
                        : {}),
                }
                : {}),
        });
    } catch {
        throw new ConnectedServiceUsageSourceBindingError(
            "Stored qualified Connected Account usage source identity is invalid",
        );
    }
}

function qualifiedUsageSourcesEqual(
    left: QualifiedConnectedServiceUsageSourceV4,
    right: QualifiedConnectedServiceUsageSourceV4,
): boolean {
    if (
        !qualifiedConnectedAccountRefsEqual(
            left.ref,
            right.ref,
        )
        || left.bindingKind !== right.bindingKind
    ) {
        return false;
    }
    if (
        left.bindingKind === "group_member"
        && right.bindingKind === "group_member"
    ) {
        return left.groupId === right.groupId
            && left.groupGeneration
                === right.groupGeneration;
    }
    return true;
}

async function findQualifiedSourceRows(
    tx: QualifiedUsageStorage,
    params: Readonly<{
        accountId: string;
        source: QualifiedConnectedServiceUsageSourceV4;
    }>,
) {
    const source =
        QualifiedConnectedServiceUsageSourceV4Schema.parse(params.source);
    const qualifiedIdentityDigest =
        createQualifiedConnectedAccountIdentityDigest(source.ref);
    return await tx.connectedServiceUsageSource.findMany({
        where: {
            accountId: params.accountId,
            qualifiedIdentityDigest,
            bindingKind: source.bindingKind === "account"
                ? { in: ["account", "profile"] }
                : "group_member",
            ...(source.bindingKind === "group_member"
                ? {
                    groupId: source.groupId,
                    ...(source.groupGeneration !== undefined
                        ? { groupGeneration: source.groupGeneration }
                        : {}),
                }
                : {}),
        },
        include: {
            credential: {
                select: {
                    id: true,
                    accountId: true,
                    servicePluginId: true,
                    serviceLocalId: true,
                    qualifiedServiceDigest: true,
                    connectedAccountId: true,
                    qualifiedIdentityDigest: true,
                },
            },
        },
        orderBy: [
            { updatedAt: "desc" },
            { id: "asc" },
        ],
        take: 2,
    });
}

type ExactQualifiedConnectedServiceUsageSource = Readonly<{
    source: QualifiedConnectedServiceUsageSourceV4;
    recordId: string;
    providerAccountId: string;
    fetchedAt: number | null;
    staleAfterMs: number | null;
}>;

type QualifiedSourceRecordWitness = Readonly<{
    providerId: string;
    accountSubjectId: string;
    subjectKind: string;
    quotaScope: string;
    quotaScopeId: string | null;
    fetchedAt: Date | null;
    staleAfterMs: number | null;
}>;

async function readExactQualifiedConnectedServiceUsageSourceWithCredentialAdmission(
    params: Readonly<{
        accountId: string;
        source: QualifiedConnectedServiceUsageSourceV4;
        expectedCredentialIncarnation?: string;
    }>,
    storage?: QualifiedUsageStorage,
): Promise<ExactQualifiedConnectedServiceUsageSource | QualifiedConnectedAccountUsageOwnershipRefusal | null> {
    try {
        const read = async (tx: QualifiedUsageStorage) => {
            const binding =
                await resolveQualifiedUsageBinding(tx, params);
            if (params.expectedCredentialIncarnation !== undefined
                && binding.credential.id !== params.expectedCredentialIncarnation) return null;
            const rows = await findQualifiedSourceRows(tx, {
                accountId: params.accountId,
                source: binding.source,
            });
            if (rows.length === 0) return await readQualifiedUsageOwnershipRefusal(tx, {
                accountId: params.accountId,
                qualifiedIdentityDigest: binding.credential.qualifiedIdentityDigest,
                credentialId: binding.credential.id,
            });
            if (rows.length > 1) {
                throw new Error(
                    "Ambiguous qualified Connected Account usage source",
                );
            }
            const row = rows[0]!;
            const recordId = row.providerAccountUsageRecordId;
            const record = await tx.providerAccountUsageRecord.findUnique({
                where: {
                    accountId_recordId: {
                        accountId: params.accountId,
                        recordId,
                    },
                },
                select: {
                    providerId: true,
                    accountSubjectId: true,
                    subjectKind: true,
                    quotaScope: true,
                    quotaScopeId: true,
                    fetchedAt: true,
                    staleAfterMs: true,
                },
            });
            if (!record) return null;
            assertQualifiedUsageOwnership({
                ref: binding.source.ref,
                providerAccountId: binding.providerAccountId,
                providerOrganizationId: binding.providerOrganizationId,
                recordProviderId: record.providerId,
                recordAccountSubjectId: record.accountSubjectId,
                recordSubjectKind: record.subjectKind,
                recordQuotaScope: record.quotaScope,
                recordQuotaScopeId: record.quotaScopeId,
            });
            return {
                source: mapQualifiedSourceRow(row),
                recordId,
                providerAccountId: record.accountSubjectId,
                fetchedAt: record.fetchedAt?.getTime() ?? null,
                staleAfterMs: record.staleAfterMs,
            };
        };
        return await (storage ? read(storage) : inReadSnapshot(read));
    } catch (error) {
        if (
            error instanceof ConnectedServiceUsageSourceBindingError
            && error.kind === "unavailable"
        ) {
            return null;
        }
        if (
            error instanceof ConnectedServiceUsageSourceOwnershipError
        ) {
            return { status: 'ownership_unproven' };
        }
        throw error;
    }
}

export async function readExactQualifiedConnectedServiceUsageSource(
    params: Readonly<{
        accountId: string;
        source: QualifiedConnectedServiceUsageSourceV4;
        expectedCredentialIncarnation?: string;
    }>,
): Promise<ExactQualifiedConnectedServiceUsageSource | QualifiedConnectedAccountUsageOwnershipRefusal | null> {
    return await readExactQualifiedConnectedServiceUsageSourceWithCredentialAdmission(
        params,
    );
}

async function upsertQualifiedSourceInTx(
    tx: QualifiedUsageStorage,
    params: Readonly<{
        accountId: string;
        providerAccountUsageRecordId: string;
        binding: Awaited<ReturnType<typeof resolveQualifiedUsageBinding>>;
        beforeWrite?: () => Promise<void>;
    }>,
) {
    const { binding } = params;
    const sourceKey = buildQualifiedUsageSourceKey(binding.source);
    const source = binding.source;
    const existing =
        await tx.connectedServiceUsageSource.findUnique({
            where: {
                accountId_sourceKey: {
                    accountId: params.accountId,
                    sourceKey,
                },
            },
            include: {
                credential: {
                    select: {
                        id: true,
                        accountId: true,
                        servicePluginId: true,
                        serviceLocalId: true,
                        qualifiedServiceDigest: true,
                        connectedAccountId: true,
                        qualifiedIdentityDigest: true,
                    },
                },
            },
        });
    if (
        existing
        && !qualifiedUsageSourcesEqual(
            mapQualifiedSourceRow(existing),
            source,
        )
    ) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Stored qualified Connected Account usage source does not match its lookup identity",
        );
    }
    const obsoleteWhere = {
        accountId: params.accountId,
        credentialId: binding.credential.id,
        ...(source.bindingKind === 'group_member'
            ? { bindingKind: 'group_member', groupId: source.groupId }
            : { bindingKind: { in: ['account', 'profile'] } }),
        sourceKey: { not: sourceKey },
    };
    const obsolete = await tx.connectedServiceUsageSource.findFirst({ where: obsoleteWhere, select: { id: true } });
    const linkChanged = !existing || existing.providerAccountUsageRecordId !== params.providerAccountUsageRecordId;
    if (!linkChanged && !obsolete) return false;
    await params.beforeWrite?.();
    if (linkChanged) {
        await tx.connectedServiceUsageSource.upsert({
            where: {
                accountId_sourceKey: {
                    accountId: params.accountId,
                    sourceKey,
                },
            },
            create: {
                accountId: params.accountId,
                serviceId: binding.credential.vendor,
                profileId: binding.credential.profileId,
                servicePluginId: binding.credential.servicePluginId,
                serviceLocalId: binding.credential.serviceLocalId,
                qualifiedServiceDigest:
                    binding.credential.qualifiedServiceDigest,
                connectedAccountId:
                    binding.credential.connectedAccountId,
                qualifiedIdentityDigest:
                    binding.credential.qualifiedIdentityDigest,
                credentialId: binding.credential.id,
                sourceKey,
                providerAccountUsageRecordId:
                    params.providerAccountUsageRecordId,
                bindingKind: source.bindingKind,
                ...(source.bindingKind === "group_member"
                    ? {
                        groupId: source.groupId,
                        groupGeneration: source.groupGeneration ?? null,
                    }
                    : {}),
            },
            update: {
                providerAccountUsageRecordId:
                    params.providerAccountUsageRecordId,
                bindingKind: source.bindingKind,
                groupId: source.bindingKind === "group_member"
                    ? source.groupId
                    : null,
                groupGeneration: source.bindingKind === "group_member"
                    ? source.groupGeneration ?? null
                    : null,
                servicePluginId: binding.credential.servicePluginId,
                serviceLocalId: binding.credential.serviceLocalId,
                qualifiedServiceDigest:
                    binding.credential.qualifiedServiceDigest,
                connectedAccountId:
                    binding.credential.connectedAccountId,
                qualifiedIdentityDigest:
                    binding.credential.qualifiedIdentityDigest,
                credentialId: binding.credential.id,
            },
        });
    }
    if (obsolete) await tx.connectedServiceUsageSource.deleteMany({ where: obsoleteWhere });
    return existing !== null && linkChanged;
}

type QualifiedProviderAccountUsageWriteResult = Readonly<{
    sourceOutcome: ProviderAccountUsageSourceLinkOutcome;
}>;

type QualifiedUsageWriteBasis = Readonly<{
    expectedCredentialRevision: string;
    expectedConfigurationRevision: string | null;
}>;

type QualifiedProviderAccountUsageWriteParams =
    ProviderAccountUsageWritePolicyParams & Readonly<{
        source: QualifiedConnectedServiceUsageSourceV4;
    }>;

type QualifiedProviderAccountUsageWriteInTxParams =
    QualifiedProviderAccountUsageWriteParams & Readonly<{
        allowLegacyUnfencedCredential?: boolean;
        expectedBasis?: QualifiedUsageWriteBasis;
    }>;

async function writeQualifiedProviderAccountUsageRecordInTx(
    tx: Tx,
    params: QualifiedProviderAccountUsageWriteInTxParams,
): Promise<QualifiedProviderAccountUsageWriteResult> {
    const {
        source,
        allowLegacyUnfencedCredential,
        expectedBasis,
        ...write
    } = params;
    let binding: Awaited<ReturnType<typeof resolveQualifiedUsageBinding>> | undefined;
    let needsFence = false;
    const beforeWrite = async () => {
        if (expectedBasis) needsFence = true;
        await write.beforeWrite?.();
    };
    const refusalKey = (admitted: NonNullable<typeof binding>) => ({
        accountId: params.accountId,
        qualifiedIdentityDigest: admitted.credential.qualifiedIdentityDigest,
        credentialId: admitted.credential.id,
    });
    try {
        await writeProviderAccountUsageRecordWithPolicy({
            ...write,
            client: tx,
            beforeWrite,
            admitSource: async () => {
                // The content transaction already holds Account admission here.
                binding = await resolveQualifiedUsageBinding(tx, {
                    accountId: params.accountId, source, allowLegacyUnfencedCredential, expectedBasis,
                });
                const key = write.recordKey;
                assertQualifiedUsageOwnership({
                    ref: binding.source.ref,
                    providerAccountId: binding.providerAccountId,
                    providerOrganizationId: binding.providerOrganizationId,
                    recordProviderId: key.providerId,
                    recordAccountSubjectId: key.accountSubjectId,
                    recordSubjectKind: key.subjectKind,
                    recordQuotaScope: key.quotaScope,
                    recordQuotaScopeId: key.quotaScopeId ?? null,
                });
            },
        });
    } catch (error) {
        if (!binding) throw error;
        if (error instanceof ConnectedServiceUsageSourceBindingError && error.kind === "unavailable") {
            return { sourceOutcome: { status: "skipped", reason: "binding_unavailable" } };
        }
        if (!(error instanceof ConnectedServiceUsageSourceOwnershipError) || error.kind !== "unproven") {
            throw error;
        }
        await beforeWrite();
        if (await rememberQualifiedUsageOwnershipRefusal(tx, refusalKey(binding))) {
            await markAccountChanged(tx, {
                accountId: params.accountId,
                ...buildConnectedServicesAccountChangeV1(source.ref.service),
            });
        }
        if (needsFence) await fenceQualifiedUsageWrite(tx, { accountId: params.accountId, source, credential: binding.credential });
        return { sourceOutcome: { status: "skipped", reason: "ownership_unproven" } };
    }
    if (!binding) throw new Error("Provider Account usage write did not admit its source");
    const sourceReplaced = await upsertQualifiedSourceInTx(tx, {
        accountId: params.accountId,
        providerAccountUsageRecordId: params.recordId,
        binding,
        beforeWrite,
    });
    const refusalCleared = await clearQualifiedUsageOwnershipRefusal(tx, refusalKey(binding));
    if (sourceReplaced || refusalCleared) {
        await markAccountChanged(tx, {
            accountId: params.accountId,
            ...buildConnectedServicesAccountChangeV1(source.ref.service),
        });
    }
    if (needsFence) await fenceQualifiedUsageWrite(tx, { accountId: params.accountId, source, credential: binding.credential });
    return { sourceOutcome: { status: "linked" } };
}

export async function writeQualifiedProviderAccountUsageRecordFromLegacyBoundary(
    params: QualifiedProviderAccountUsageWriteParams,
): Promise<QualifiedProviderAccountUsageWriteResult> {
    const serviceId =
        resolveLegacyServiceIdForQualifiedConnectedAccountService(
            params.source.ref.service,
        );
    if (!serviceId) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Legacy usage source does not map to a built-in service",
        );
    }
    if (!isConnectedServiceUsageProviderCompatible({
        providerId: params.recordKey.providerId,
        serviceId,
    })) {
        throw new ConnectedServiceUsageSourceOwnershipError(
            "Provider account usage record is not compatible with the connected-service source",
        );
    }
    return await inTx(async (tx) =>
        await writeQualifiedProviderAccountUsageRecordInTx(
            tx,
            params,
        ), { /* Compatibility writes reuse the Account-admitted PAU content CAS. */ isolationLevel: "ReadCommitted" });
}

type QualifiedUsageCredential = Awaited<ReturnType<typeof resolveQualifiedCredential>>["credential"];

function assertQualifiedUsageWriteBasis(credential: QualifiedUsageCredential, expected: QualifiedUsageWriteBasis): void {
    const { credentialRevision } = resolveQualifiedConnectedAccountStoredMetadata({ rowId: credential.id, metadata: credential.metadata });
    const configurationRevision = credential.configurationRevision;
    if (credentialRevision !== expected.expectedCredentialRevision) {
        throw new QualifiedConnectedAccountUsageBasisError({ reason: "credential_revision_mismatch", credentialRevision, configurationRevision });
    }
    if (configurationRevision !== expected.expectedConfigurationRevision) {
        throw new QualifiedConnectedAccountUsageBasisError({ reason: "configuration_revision_mismatch", credentialRevision, configurationRevision });
    }
}

/** Hold credential/member tuples only after publication. Lifecycle writers acquire Account first. */
async function fenceQualifiedUsageWrite(tx: Tx, params: Readonly<{
    accountId: string;
    source: QualifiedConnectedServiceUsageSourceV4;
    credential: QualifiedUsageCredential;
}>): Promise<void> {
    const { credential } = params;
    const locked = await tx.serviceAccountToken.updateMany({
        where: { id: credential.id, updatedAt: credential.updatedAt, configurationRevision: credential.configurationRevision },
        data: { updatedAt: credential.updatedAt },
    });
    if (locked.count !== 1) {
        const latest = await resolveQualifiedCredential(tx, { accountId: params.accountId, ref: params.source.ref });
        const { credentialRevision } = resolveQualifiedConnectedAccountStoredMetadata({ rowId: latest.credential.id, metadata: latest.credential.metadata });
        throw new QualifiedConnectedAccountUsageBasisError({ reason: "concurrent_mutation", credentialRevision, configurationRevision: latest.credential.configurationRevision });
    }
    if (params.source.bindingKind === "group_member") {
        // The credential comparison above holds the admitted tuple until commit.
        await resolveQualifiedUsageGroupGeneration(tx, {
            accountId: params.accountId, source: params.source, credential, fenceGroupMembership: true,
        });
    }
}

export async function writeQualifiedProviderAccountUsageRecord(
    params: QualifiedProviderAccountUsageWriteParams & QualifiedUsageWriteBasis,
): Promise<QualifiedProviderAccountUsageWriteResult> {
    const { expectedCredentialRevision, expectedConfigurationRevision, ...write } = params;
    return await inTx(async tx => await writeQualifiedProviderAccountUsageRecordInTx(tx, {
        ...write, expectedBasis: { expectedCredentialRevision, expectedConfigurationRevision },
    }), { transactionClass: "qualified-provider-account-usage.write" });
}

type LegacyConnectedServiceQuotaCompatibilityWriteParams = Readonly<{
    accountId: string;
    serviceId: ConnectedServiceId;
    profileId: string;
    status: ProviderAccountUsageWritePolicyParams["status"];
    fetchedAt: number;
    staleAfterMs: number;
}> & (
    | Readonly<{
        payloadMode: "plain_json_v1";
        snapshot: ConnectedServiceQuotaSnapshotV1;
    }>
    | Readonly<{
        payloadMode: "sealed_account_scoped_v1";
        sealed: SealedConnectedServiceQuotaSnapshotV1;
    }>
);

function projectLegacyQuotaSourceToProviderAccountUsage(
    source: ConnectedServiceQuotaSnapshotV1["source"],
) {
    switch (source) {
        case "in_band_provider_snapshot":
            return "runtimeSignal" as const;
        case "provider_api":
            return "providerHttp" as const;
        case "background_fetch":
            return "proxy" as const;
        case "user_probe":
            return "connectedServiceProbe" as const;
        case "cached":
            return "cached" as const;
        case "manual_refresh":
            return "manual" as const;
        default:
            return "unknown" as const;
    }
}

function projectLegacyQuotaConfidenceToProviderAccountUsage(
    confidence: ConnectedServiceQuotaSnapshotV1["confidence"],
) {
    if (confidence === "exact") return "confirmed" as const;
    if (confidence === "estimated") return "estimated" as const;
    return "unknown" as const;
}

function buildLegacyConnectedServiceQuotaProviderAccountUsageSnapshot(
    params: Readonly<{
        serviceId: ConnectedServiceId;
        providerAccountId: string;
        snapshot: ConnectedServiceQuotaSnapshotV1;
    }>,
) {
    const recordKey = {
        providerId: params.serviceId,
        accountSubjectId: params.providerAccountId,
        subjectKind: "account",
        quotaScope: "account",
    } as const;
    const recordId = buildProviderAccountUsageRecordId(recordKey);
    return {
        recordId,
        recordKey,
        snapshot: ProviderAccountUsageSnapshotV1Schema.parse({
            v: 1,
            recordId,
            recordKey,
            providerId: params.serviceId,
            accountSubject: {
                kind: "providerSubject",
                id: params.providerAccountId,
            },
            observedAtMs: params.snapshot.fetchedAt,
            fetchedAtMs: params.snapshot.fetchedAt,
            staleAfterMs: params.snapshot.staleAfterMs,
            source: projectLegacyQuotaSourceToProviderAccountUsage(
                params.snapshot.source,
            ),
            confidence: projectLegacyQuotaConfidenceToProviderAccountUsage(
                params.snapshot.confidence,
            ),
            planLabel: params.snapshot.planLabel,
            accountLabel: params.snapshot.accountLabel,
            ...(params.snapshot.recoveryCredits
                ? { recoveryCredits: params.snapshot.recoveryCredits }
                : {}),
            ...(params.snapshot.recoveryCreditDetails
                ? { recoveryCreditDetails: params.snapshot.recoveryCreditDetails }
                : {}),
            meters: params.snapshot.meters,
        }),
    };
}

async function assertLegacyConnectedServiceQuotaCredentialCurrentInTx(
    tx: QualifiedUsageStorage,
    params: Readonly<{
        accountId: string;
        credential: Readonly<{
            id: string;
            accountId: string;
            updatedAt: Date;
            configurationRevision: string | null;
        }>;
    }>,
): Promise<void> {
    const locked = await tx.serviceAccountToken.updateMany({
        where: {
            id: params.credential.id,
            accountId: params.accountId,
            updatedAt: params.credential.updatedAt,
            configurationRevision: params.credential.configurationRevision,
        },
        // This is a compare-and-swap fence only: it preserves the stored
        // credential bytes and metadata while proving the resolved binding is
        // still the current row that owns this compatibility write.
        data: { updatedAt: params.credential.updatedAt },
    });
    if (locked.count !== 1) {
        throw new ConnectedServiceUsageSourceBindingError(
            "Legacy connected-service quota credential changed before write",
            "unavailable",
        );
    }
}

export async function writeLegacyConnectedServiceQuotaCompatibilityRecord(
    params: LegacyConnectedServiceQuotaCompatibilityWriteParams,
): Promise<void> {
    const source = {
        ref: {
            service: resolveLegacyQualifiedConnectedAccountService(
                params.serviceId,
            ),
            accountId: params.profileId,
        },
        bindingKind: "account" as const,
    };
    await inTx(async (tx) => {
        const binding = await resolveQualifiedUsageBinding(tx, {
            accountId: params.accountId,
            source,
            allowLegacyUnfencedCredential: true,
        });
        if (binding.providerAccountId === null) {
            throw new ConnectedServiceUsageSourceOwnershipError(
                "Legacy connected-service quota lacks a provider account identity",
                "unproven",
            );
        }
        if (params.payloadMode === "plain_json_v1") {
            if (
                params.snapshot.fetchedAt !== params.fetchedAt
                || params.snapshot.staleAfterMs !== params.staleAfterMs
            ) {
                throw new ProviderAccountUsagePayloadInvariantError(
                    "Legacy connected-service quota metadata does not match snapshot timing",
                );
            }
            const providerUsage =
                buildLegacyConnectedServiceQuotaProviderAccountUsageSnapshot({
                    serviceId: params.serviceId,
                    providerAccountId: binding.providerAccountId,
                    snapshot: params.snapshot,
                });
            const result =
                await writeQualifiedProviderAccountUsageRecordInTx(tx, {
                    accountId: params.accountId,
                    recordId: providerUsage.recordId,
                    recordKey: providerUsage.recordKey,
                    payloadMode: "plain_json_v1",
                    status: params.status,
                    fetchedAt: params.fetchedAt,
                    staleAfterMs: params.staleAfterMs,
                    snapshot: providerUsage.snapshot,
                    source,
                    allowLegacyUnfencedCredential: true,
                });
            if (result.sourceOutcome.status !== "linked") {
                throw new ConnectedServiceUsageSourceBindingError(
                    "Legacy connected-service quota source could not be linked",
                    "unavailable",
                );
            }
            await deleteReleasedConnectedServiceQuotaSnapshotInStorage(tx, params);
            await assertLegacyConnectedServiceQuotaCredentialCurrentInTx(tx, {
                accountId: params.accountId,
                credential: binding.credential,
            });
            return;
        }

        if (!isAccountScopedBlobCiphertextForKind({ kind: "connected_service_quota_snapshot", ciphertext: params.sealed.ciphertext })) {
            throw new ProviderAccountUsagePayloadInvariantError(
                "Legacy connected-service quota ciphertext has an unsupported kind",
            );
        }
        const recordKey = {
            providerId: params.serviceId,
            accountSubjectId: binding.providerAccountId,
            subjectKind: "account",
            quotaScope: "account",
        } as const;
        const result =
            await writeQualifiedProviderAccountUsageRecordInTx(tx, {
                accountId: params.accountId,
                recordId: buildProviderAccountUsageRecordId(recordKey),
                recordKey,
                payloadMode: "sealed_account_scoped_v1",
                status: params.status,
                fetchedAt: params.fetchedAt,
                staleAfterMs: params.staleAfterMs,
                sealedPayload: params.sealed,
                legacyQuotaCompatibility: {
                    source: {
                        serviceId: params.serviceId,
                        profileId: params.profileId,
                        bindingKind: "profile",
                    },
                    sealed: params.sealed,
                },
                source,
                allowLegacyUnfencedCredential: true,
            });
        if (result.sourceOutcome.status !== "linked") {
            throw new ConnectedServiceUsageSourceBindingError(
                "Legacy connected-service quota source could not be linked",
                "unavailable",
            );
        }
        await deleteReleasedConnectedServiceQuotaSnapshotInStorage(tx, params);
        // Match the qualified writer: validate the captured credential last so
        // Account publication never waits while holding its credential tuple.
        await assertLegacyConnectedServiceQuotaCredentialCurrentInTx(tx, {
            accountId: params.accountId,
            credential: binding.credential,
        });
    }, { /* Account admission, the usage content CAS and the final credential fence protect this account source. */ isolationLevel: "ReadCommitted" });
}

async function listQualifiedUsageSourcesForRecordInStorage(
    storage: QualifiedUsageStorage,
    params: Readonly<{ accountId: string; recordId: string }>,
): Promise<QualifiedConnectedServiceUsageSourceV4[]> {
    const rows = await storage.connectedServiceUsageSource.findMany({
        where: {
            accountId: params.accountId,
            providerAccountUsageRecordId: params.recordId,
            bindingKind: {
                in: ["account", "profile", "group_member"],
            },
        },
        include: {
            credential: {
                select: {
                    id: true,
                    accountId: true,
                    servicePluginId: true,
                    serviceLocalId: true,
                    qualifiedServiceDigest: true,
                    connectedAccountId: true,
                    qualifiedIdentityDigest: true,
                    metadata: true,
                },
            },
            providerAccountUsageRecord: {
                select: { providerId: true, accountSubjectId: true, subjectKind: true, quotaScope: true, quotaScopeId: true },
            },
        },
        orderBy: [
            { qualifiedServiceDigest: "asc" },
            { qualifiedIdentityDigest: "asc" },
            { sourceKey: "asc" },
        ],
    });
    // Every source the record is linked through. Sources are derived from the
    // credential and group lists — one per account binding plus one per group
    // membership — and must still match that credential's current provider context.
    // Sources carry no capacity of their own, and this reader also
    // decides whether the record's DELETE and refresh routes can see it at all.
    return rows.flatMap(projectOwnedQualifiedUsageSource);
}

function projectOwnedQualifiedUsageSource(row: Parameters<typeof mapQualifiedSourceRow>[0] & Readonly<{
    credential: Readonly<{ metadata: unknown }>;
    providerAccountUsageRecord: Readonly<{
        providerId: string;
        accountSubjectId: string;
        subjectKind: string;
        quotaScope: string;
        quotaScopeId: string | null;
    }>;
}>): QualifiedConnectedServiceUsageSourceV4[] {
    const source = mapQualifiedSourceRow(row);
    const metadata = resolveQualifiedConnectedAccountStoredMetadata({ rowId: row.credential.id, metadata: row.credential.metadata });
    const record = row.providerAccountUsageRecord;
    try {
        assertQualifiedUsageOwnership({
            ref: source.ref,
            providerAccountId: metadata.presentation.providerIdentity?.accountId ?? null,
            providerOrganizationId: metadata.presentation.providerIdentity?.organizationId ?? null,
            recordProviderId: record.providerId,
            recordAccountSubjectId: record.accountSubjectId,
            recordSubjectKind: record.subjectKind,
            recordQuotaScope: record.quotaScope,
            recordQuotaScopeId: record.quotaScopeId,
        });
    } catch (error) {
        if (error instanceof ConnectedServiceUsageSourceOwnershipError) return [];
        throw error;
    }
    return [source];
}

export async function listQualifiedUsageSourcesForRecord(
    params: Readonly<{ accountId: string; recordId: string }>,
): Promise<QualifiedConnectedServiceUsageSourceV4[]> {
    return await listQualifiedUsageSourcesForRecordInStorage(db, params);
}

export async function readQualifiedProviderAccountUsageRecord(
    params: Readonly<{ accountId: string; recordId: string }>,
): Promise<QualifiedProviderAccountUsageAdmission> {
    return await inReadSnapshot(async (tx) =>
        await admitQualifiedProviderAccountUsageRecordInTx(tx, params), { singleStatementRead: true });
}

export async function readQualifiedProviderAccountUsageHistory(params: Readonly<{ accountId: string }> & ReturnType<typeof import('@happier-dev/protocol/connect/providerAccountUsageHistory').QualifiedProviderAccountUsageHistoryRequestV4Schema.parse>): Promise<
    Exclude<QualifiedProviderAccountUsageAdmission, { status: 'resolved' }>
    | ({ status: 'resolved' } & Awaited<ReturnType<typeof readProviderAccountUsagePageProjection>>)
    | Readonly<{ status: 'resolved'; entries: ReturnType<typeof parseProviderAccountUsageHistoryEntry>[];
        nextCursor: Awaited<ReturnType<typeof readProviderAccountUsageHistoryPageRows>>['nextCursor'] }>
> {
    const captured = await inReadSnapshot(async tx => {
        let admitted;
        try { admitted = await admitQualifiedProviderAccountUsageRecordInTx(tx, params, { includePageProjection: 'projection' in params }); }
        catch (error) {
            if ('projection' in params && error instanceof ProviderAccountUsagePayloadInvariantError) return { status: 'storage_mode_mismatch' as const };
            throw error;
        }
        if (admitted.status !== 'resolved') return admitted;
        if ('projection' in params) {
            try {
                const stored = admitted.record.metadata?.pageProjection;
                if (stored && !projectionMatchesMode(stored, admitted.record)) return { status: 'storage_mode_mismatch' as const };
                return { status: 'resolved' as const, ...await readProviderAccountUsagePageProjection(params, tx, { projection: stored }) };
            }
            catch (error) {
                if (error instanceof ProviderAccountUsagePayloadInvariantError) return { status: 'storage_mode_mismatch' as const };
                throw error;
            }
        }
        const historyPage = 'history' in params
            ? await readProviderAccountUsageHistoryPageRows(params, tx)
            : { entries: [await readProviderAccountUsageHistoryWitnessRow(params, tx)].filter((entry): entry is NonNullable<typeof entry> => entry !== null), nextCursor: null };
        return { status: 'resolved' as const, historyPage, payloadMode: admitted.record.payloadMode };
    });
    if (!('historyPage' in captured) || captured.historyPage === undefined) return captured;
    // Admission and row capture share one database snapshot. Decoding large
    // pages must not hold that connection through CPU work or HTTP delivery.
    const entries = parseQualifiedProviderAccountUsageHistoryEntries(captured.historyPage.entries, {
        accountId: params.accountId, recordId: params.recordId, payloadMode: captured.payloadMode,
    });
    if (!entries) return { status: 'storage_mode_mismatch' as const };
    return { status: 'resolved' as const, entries, nextCursor: captured.historyPage.nextCursor };
}

function projectionMatchesMode(value: Pick<ReturnType<typeof ProviderAccountUsagePageProjectionWriteV1Schema.parse>, 'content'>, record: StoredProviderAccountUsageRecord) {
    return usageDocumentMatchesMode(value, record, 'provider_account_usage_page_projection');
}

function usageDocumentMatchesMode(value: Readonly<{ content: { t: 'plain'; v: unknown } | { t: 'encrypted'; c: string } }>,
    record: StoredProviderAccountUsageRecord, kind: Parameters<typeof isAccountScopedBlobCiphertextForKind>[0]['kind']) {
    return record.payloadMode === 'plain_json_v1' ? value.content.t === 'plain'
        : value.content.t === 'encrypted' && isAccountScopedBlobCiphertextForKind({ kind, ciphertext: value.content.c });
}

function daySummaryMatchesRecord(payload: StoredProviderAccountUsageDaySummaryV1, record: StoredProviderAccountUsageRecord, dayStartAtMs: number) {
    return daySummaryContentMatches(payload, record.recordId, dayStartAtMs,
        record.payloadMode === 'plain_json_v1' ? 'plain' : 'encrypted');
}

type QualifiedProviderAccountUsageDaySummariesResult =
    | Exclude<QualifiedProviderAccountUsageAdmission, { status: 'resolved' }>
    | ({ status: 'resolved' } & Awaited<ReturnType<typeof readProviderAccountUsageDaySummaries>>);

export async function readQualifiedProviderAccountUsageDaySummaries(
    params: Readonly<{ accountId: string }> & ReturnType<typeof ProviderAccountUsageDaySummaryReadV1Schema.parse>,
): Promise<QualifiedProviderAccountUsageDaySummariesResult> {
    return await inReadSnapshot(async tx => {
        const admitted = await admitQualifiedProviderAccountUsageRecordInTx(tx, params);
        if (admitted.status !== 'resolved') return admitted;
        return readQualifiedProviderAccountUsageDaySummariesInTx(tx, params, admitted.record);
    });
}

async function readQualifiedProviderAccountUsageDaySummariesInTx(
    tx: Parameters<typeof readProviderAccountUsageDaySummaries>[1],
    params: Readonly<{ accountId: string }> & ReturnType<typeof ProviderAccountUsageDaySummaryReadV1Schema.parse>,
    record: StoredProviderAccountUsageRecord,
): Promise<QualifiedProviderAccountUsageDaySummariesResult> {
        try {
            const indexedPendingDays = Array.isArray(record.metadata?.daySummaryPendingDays)
                ? record.metadata.daySummaryPendingDays
                : null;
            const result = await readProviderAccountUsageDaySummaries({ ...params, indexedPendingDays }, tx);
            const summaries = [...result.summaries, ...result.missingDays.flatMap(day => day.precedingSummary ? [day.precedingSummary] : [])];
            if (summaries.some(day => !daySummaryMatchesRecord(day.payload, record, day.dayStartAtMs))) return { status: 'storage_mode_mismatch' as const };
            return { status: 'resolved' as const, ...result };
        } catch (error) {
            if (error instanceof ProviderAccountUsagePayloadInvariantError) return { status: 'storage_mode_mismatch' as const };
            throw error;
        }
}

type QualifiedUsageBatchQuery = Extract<ProviderAccountUsageDaySummaryBatchQueryV1, { source: unknown } | { recordId: string }>;

type QualifiedUsageBatchQueryProjectionResult =
    | Exclude<QualifiedProviderAccountUsageAdmission, { status: 'resolved' }>
    | ({ status: 'resolved' } & Awaited<ReturnType<typeof readProviderAccountUsagePageProjection>>);

type QualifiedUsageBatchQueryResult =
    | Readonly<{
        source: QualifiedConnectedAccountUsageOwnershipRefusal | null;
        current?: undefined;
        summary?: undefined;
        projection?: undefined;
    }>
    | Readonly<{
        source: ExactQualifiedConnectedServiceUsageSource | undefined;
        current: QualifiedProviderAccountUsageAdmission;
        summary: QualifiedProviderAccountUsageDaySummariesResult | undefined;
        projection?: QualifiedUsageBatchQueryProjectionResult;
    }>;

type BatchQualifiedCredentialRow = Readonly<{
    id: string;
    accountId: string;
    servicePluginId: string;
    serviceLocalId: string;
    qualifiedServiceDigest: string;
    connectedAccountId: string;
    qualifiedIdentityDigest: string;
    metadata: unknown;
}>;

type BatchQualifiedUsageSourceRow = Readonly<{
    id: string;
    accountId: string;
    servicePluginId: string;
    serviceLocalId: string;
    qualifiedServiceDigest: string;
    connectedAccountId: string;
    qualifiedIdentityDigest: string;
    credentialId: string;
    providerAccountUsageRecordId: string;
    bindingKind: string;
    groupId: string | null;
    groupGeneration: number | null;
    credential: BatchQualifiedCredentialRow;
}>;

/** Coverage, projection and maintenance reads share one sequential batched admission snapshot. */
export async function readQualifiedProviderAccountUsageBatchQueries(params: Readonly<{
    accountId: string; queries: readonly QualifiedUsageBatchQuery[];
}>): Promise<PromiseSettledResult<QualifiedUsageBatchQueryResult>[]> {
    if (!params.queries.length) return [];
    const { accountId } = params;
    return await inReadSnapshot(async tx => {
        let accountAdmission: ReturnType<typeof readQualifiedUsageAccountAdmission> | undefined;
        const readAccountAdmission: typeof readQualifiedUsageAccountAdmission = row =>
            accountAdmission ??= readQualifiedUsageAccountAdmission(row);

        type Slot = {
            query: QualifiedUsageBatchQuery;
            parsedSource?: QualifiedConnectedServiceUsageSourceV4;
            identityDigest?: string;
            groupDigest?: string;
            binding?: {
                source: QualifiedConnectedServiceUsageSourceV4;
                credential: BatchQualifiedCredentialRow;
                providerAccountId: string | null;
                providerOrganizationId: string | null;
            };
            group?: QualifiedUsageGroupRow;
            sourceRow?: BatchQualifiedUsageSourceRow;
            resolvedSource?: ExactQualifiedConnectedServiceUsageSource;
            recordId?: string;
            current?: QualifiedProviderAccountUsageAdmission;
            summary?: QualifiedProviderAccountUsageDaySummariesResult;
            settled?: PromiseSettledResult<QualifiedUsageBatchQueryResult>;
        };

        const slots: Slot[] = params.queries.map(query => {
            if (!('source' in query)) return { query, recordId: query.recordId };
            try {
                const parsedSource = QualifiedConnectedServiceUsageSourceV4Schema.parse(query.source);
                const identityDigest = createQualifiedConnectedAccountIdentityDigest(parsedSource.ref);
                const groupDigest = parsedSource.bindingKind === 'group_member'
                    ? createQualifiedConnectedAccountGroupDigest({ service: parsedSource.ref.service, groupId: parsedSource.groupId })
                    : undefined;
                return { query, parsedSource, identityDigest, groupDigest };
            } catch (error) {
                return { query, settled: { status: 'rejected', reason: error } };
            }
        });

        // 1. Batch credential (and optional group/member) bindings for source-addressed queries.
        const sourceSlots = slots.filter(slot => !slot.settled && slot.parsedSource !== undefined);
        if (sourceSlots.length > 0) {
            const uniqueIdentityDigests = [...new Set(sourceSlots.map(slot => slot.identityDigest!))];
            const credentialsByDigest = new Map<string, BatchQualifiedCredentialRow>();
            for (const chunk of portableQueryChunks({ values: uniqueIdentityDigests, bindingsPerValue: 1, fixedBindings: 1 })) {
                const rows = await tx.serviceAccountToken.findMany({
                    where: {
                        accountId,
                        qualifiedIdentityDigest: chunk.length === 1 ? chunk[0]! : { in: [...chunk] },
                    },
                    select: {
                        id: true,
                        accountId: true,
                        servicePluginId: true,
                        serviceLocalId: true,
                        qualifiedServiceDigest: true,
                        connectedAccountId: true,
                        qualifiedIdentityDigest: true,
                        metadata: true,
                    },
                });
                for (const row of rows) credentialsByDigest.set(row.qualifiedIdentityDigest, row);
            }

            for (const slot of sourceSlots) {
                try {
                    const resolved = resolveQualifiedCredentialRow(
                        credentialsByDigest.get(slot.identityDigest!) ?? null,
                        { ref: slot.parsedSource!.ref },
                    );
                    slot.binding = { source: slot.parsedSource!, ...resolved };
                } catch (error) {
                    if (error instanceof ConnectedServiceUsageSourceBindingError && error.kind === 'unavailable') {
                        slot.settled = { status: 'fulfilled', value: { source: null } };
                    } else {
                        slot.settled = { status: 'rejected', reason: error };
                    }
                }
            }

            const groupSlots = sourceSlots.filter(slot => !slot.settled && slot.binding?.source.bindingKind === 'group_member');
            if (groupSlots.length > 0) {
                const uniqueGroupDigests = [...new Set(groupSlots.map(slot => slot.groupDigest!))];
                const groupsByDigest = new Map<string, QualifiedUsageGroupRow>();
                for (const chunk of portableQueryChunks({ values: uniqueGroupDigests, bindingsPerValue: 1, fixedBindings: 1 })) {
                    const rows = await tx.connectedServiceAuthGroup.findMany({
                        where: {
                            accountId,
                            qualifiedGroupDigest: chunk.length === 1 ? chunk[0]! : { in: [...chunk] },
                        },
                        select: {
                            id: true,
                            accountId: true,
                            servicePluginId: true,
                            serviceLocalId: true,
                            generation: true,
                            qualifiedServiceDigest: true,
                            qualifiedGroupDigest: true,
                            groupId: true,
                        },
                    });
                    for (const row of rows) groupsByDigest.set(row.qualifiedGroupDigest, row);
                }

                for (const slot of groupSlots) {
                    try {
                        const groupSource = slot.binding!.source as Extract<QualifiedConnectedServiceUsageSourceV4, { bindingKind: 'group_member' }>;
                        slot.group = assertQualifiedUsageGroupRow(groupsByDigest.get(slot.groupDigest!) ?? null, {
                            accountId,
                            source: groupSource,
                            credential: slot.binding!.credential,
                            qualifiedGroupDigest: slot.groupDigest!,
                        });
                    } catch (error) {
                        if (error instanceof ConnectedServiceUsageSourceBindingError && error.kind === 'unavailable') {
                            slot.settled = { status: 'fulfilled', value: { source: null } };
                        } else {
                            slot.settled = { status: 'rejected', reason: error };
                        }
                    }
                }

                const memberSlots = groupSlots.filter(slot => !slot.settled && slot.group !== undefined);
                if (memberSlots.length > 0) {
                    const credentialIdsByGroupId = new Map<string, Set<string>>();
                    for (const slot of memberSlots) {
                        let set = credentialIdsByGroupId.get(slot.group!.id);
                        if (!set) {
                            set = new Set<string>();
                            credentialIdsByGroupId.set(slot.group!.id, set);
                        }
                        set.add(slot.binding!.credential.id);
                    }
                    const memberByPair = new Map<string, QualifiedUsageGroupMemberRow>();
                    for (const groupChunk of portableQueryChunks({ values: [...credentialIdsByGroupId.keys()], bindingsPerValue: 2, fixedBindings: 1 })) {
                        const neededCredIds = new Set<string>();
                        for (const groupId of groupChunk) {
                            for (const credId of credentialIdsByGroupId.get(groupId)!) neededCredIds.add(credId);
                        }
                        for (const credChunk of portableQueryChunks({
                            values: [...neededCredIds],
                            bindingsPerValue: 1,
                            fixedBindings: 1 + groupChunk.length,
                        })) {
                            const rows = await tx.connectedServiceAuthGroupMember.findMany({
                                where: {
                                    accountId,
                                    groupDbId: groupChunk.length === 1 ? groupChunk[0]! : { in: [...groupChunk] },
                                    credentialId: credChunk.length === 1 ? credChunk[0]! : { in: [...credChunk] },
                                },
                                select: {
                                    groupDbId: true,
                                    accountId: true,
                                    credentialId: true,
                                    qualifiedServiceDigest: true,
                                    qualifiedGroupDigest: true,
                                    qualifiedIdentityDigest: true,
                                    enabled: true,
                                    updatedAt: true,
                                },
                            });
                            for (const row of rows) {
                                if (row.credentialId !== null) {
                                    memberByPair.set(`${row.groupDbId}\0${row.credentialId}`, row);
                                }
                            }
                        }
                    }

                    for (const slot of memberSlots) {
                        try {
                            const groupSource = slot.binding!.source as Extract<QualifiedConnectedServiceUsageSourceV4, { bindingKind: 'group_member' }>;
                            assertQualifiedUsageGroupMemberRow(
                                memberByPair.get(`${slot.group!.id}\0${slot.binding!.credential.id}`) ?? null,
                                { accountId, group: slot.group!, credential: slot.binding!.credential },
                            );
                            const admittedGeneration = assertQualifiedUsageGroupGeneration(groupSource, slot.group!.generation);
                            slot.binding = { ...slot.binding!, source: { ...groupSource, groupGeneration: admittedGeneration } };
                        } catch (error) {
                            if (error instanceof ConnectedServiceUsageSourceBindingError && error.kind === 'unavailable') {
                                slot.settled = { status: 'fulfilled', value: { source: null } };
                            } else {
                                slot.settled = { status: 'rejected', reason: error };
                            }
                        }
                    }
                }
            }

            // 2. Batch usage source lookups and ownership-refusal fallback for bound source queries.
            const boundSourceSlots = sourceSlots.filter(slot => !slot.settled && slot.binding !== undefined);
            if (boundSourceSlots.length > 0) {
                const boundIdentityDigests = [...new Set(boundSourceSlots.map(slot => slot.identityDigest!))];
                const sourceRowsByDigest = new Map<string, Array<Omit<BatchQualifiedUsageSourceRow, 'credential'>>>();
                for (const chunk of portableQueryChunks({ values: boundIdentityDigests, bindingsPerValue: 1, fixedBindings: 4 })) {
                    const rows = await tx.connectedServiceUsageSource.findMany({
                        where: {
                            accountId,
                            qualifiedIdentityDigest: chunk.length === 1 ? chunk[0]! : { in: [...chunk] },
                            bindingKind: { in: ['account', 'profile', 'group_member'] },
                        },
                        select: {
                            id: true,
                            accountId: true,
                            servicePluginId: true,
                            serviceLocalId: true,
                            qualifiedServiceDigest: true,
                            connectedAccountId: true,
                            qualifiedIdentityDigest: true,
                            credentialId: true,
                            providerAccountUsageRecordId: true,
                            bindingKind: true,
                            groupId: true,
                            groupGeneration: true,
                        },
                        orderBy: [
                            { updatedAt: 'desc' },
                            { id: 'asc' },
                        ],
                    });
                    for (const row of rows) {
                        let list = sourceRowsByDigest.get(row.qualifiedIdentityDigest);
                        if (!list) {
                            list = [];
                            sourceRowsByDigest.set(row.qualifiedIdentityDigest, list);
                        }
                        list.push(row);
                    }
                }

                const needsRefusalSlots: Slot[] = [];
                for (const slot of boundSourceSlots) {
                    const boundSource = slot.binding!.source;
                    const candidates = sourceRowsByDigest.get(slot.identityDigest!) ?? [];
                    const matching: Array<Omit<BatchQualifiedUsageSourceRow, 'credential'>> = [];
                    for (const row of candidates) {
                        if (boundSource.bindingKind === 'account') {
                            if (row.bindingKind !== 'account' && row.bindingKind !== 'profile') continue;
                        } else {
                            if (row.bindingKind !== 'group_member' || row.groupId !== boundSource.groupId) continue;
                            if (boundSource.groupGeneration !== undefined && row.groupGeneration !== boundSource.groupGeneration) continue;
                        }
                        matching.push(row);
                        if (matching.length > 1) break;
                    }
                    if (matching.length === 0) {
                        needsRefusalSlots.push(slot);
                    } else if (matching.length > 1) {
                        slot.settled = { status: 'rejected', reason: new Error('Ambiguous qualified Connected Account usage source') };
                    } else {
                        const row = matching[0]!;
                        slot.sourceRow = { ...row, credential: slot.binding!.credential };
                        slot.recordId = row.providerAccountUsageRecordId;
                    }
                }

                if (needsRefusalSlots.length > 0) {
                    const refusalCredIds = [...new Set(needsRefusalSlots.map(slot => slot.binding!.credential.id))];
                    const refusalKeys = new Set<string>();
                    for (const chunk of portableQueryChunks({ values: refusalCredIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                        const rows = await tx.qualifiedConnectedAccountUsageRefusal.findMany({
                            where: {
                                accountId,
                                credentialId: chunk.length === 1 ? chunk[0]! : { in: [...chunk] },
                            },
                            select: {
                                qualifiedIdentityDigest: true,
                                credentialId: true,
                            },
                        });
                        for (const row of rows) refusalKeys.add(`${row.qualifiedIdentityDigest}\0${row.credentialId}`);
                    }
                    for (const slot of needsRefusalSlots) {
                        const key = `${slot.binding!.credential.qualifiedIdentityDigest}\0${slot.binding!.credential.id}`;
                        slot.settled = {
                            status: 'fulfilled',
                            value: { source: refusalKeys.has(key) ? { status: 'ownership_unproven' } : null },
                        };
                    }
                }
            }
        }

        // 3. Batch Account + ProviderAccountUsageRecord (+ sources for recordId queries) admission rows.
        const admissionSlots = slots.filter(slot => !slot.settled && slot.recordId !== undefined);
        const falseNoProjIds = new Set<string>();
        const falseWithProjIds = new Set<string>();
        const trueNoProjIds = new Set<string>();
        const trueWithProjIds = new Set<string>();
        for (const slot of admissionSlots) {
            const wantsProjection = slot.query.projection !== undefined;
            if ('recordId' in slot.query) {
                (wantsProjection ? falseWithProjIds : falseNoProjIds).add(slot.recordId!);
            } else {
                (wantsProjection ? trueWithProjIds : trueNoProjIds).add(slot.recordId!);
            }
        }
        // Any recordId already fetched with addressedSource: false has the exact same Account+Record columns.
        for (const recordId of falseNoProjIds) trueNoProjIds.delete(recordId);
        for (const recordId of falseWithProjIds) trueWithProjIds.delete(recordId);

        const falseNoProjRows = falseNoProjIds.size > 0
            ? await readQualifiedProviderAccountUsageAdmissionRowsBatchInTx(tx, { accountId, recordIds: [...falseNoProjIds] },
                { includePageProjection: false, addressedSource: false })
            : new Map<string, readonly RawAdmittedUsageRow[]>();
        const falseWithProjRows = falseWithProjIds.size > 0
            ? await readQualifiedProviderAccountUsageAdmissionRowsBatchInTx(tx, { accountId, recordIds: [...falseWithProjIds] },
                { includePageProjection: true, addressedSource: false })
            : new Map<string, readonly RawAdmittedUsageRow[]>();
        const trueNoProjRows = trueNoProjIds.size > 0
            ? await readQualifiedProviderAccountUsageAdmissionRowsBatchInTx(tx, { accountId, recordIds: [...trueNoProjIds] },
                { includePageProjection: false, addressedSource: true })
            : new Map<string, readonly RawAdmittedUsageRow[]>();
        const trueWithProjRows = trueWithProjIds.size > 0
            ? await readQualifiedProviderAccountUsageAdmissionRowsBatchInTx(tx, { accountId, recordIds: [...trueWithProjIds] },
                { includePageProjection: true, addressedSource: true })
            : new Map<string, readonly RawAdmittedUsageRow[]>();

        for (const slot of admissionSlots) {
            const wantsProjection = slot.query.projection !== undefined;
            const recordId = slot.recordId!;
            const admittedRows = 'recordId' in slot.query
                ? (wantsProjection ? falseWithProjRows.get(recordId) : falseNoProjRows.get(recordId)) ?? []
                : (wantsProjection
                    ? (trueWithProjRows.get(recordId) ?? falseWithProjRows.get(recordId))
                    : (trueNoProjRows.get(recordId) ?? falseNoProjRows.get(recordId))) ?? [];

            if ('source' in slot.query) {
                const row = admittedRows[0];
                if (!row?.rec_providerId || row.rec_accountSubjectId === null || row.rec_subjectKind === null || row.rec_quotaScope === null) {
                    slot.settled = { status: 'fulfilled', value: { source: null } };
                    continue;
                }
                const witness: QualifiedSourceRecordWitness = {
                    providerId: row.rec_providerId,
                    accountSubjectId: row.rec_accountSubjectId,
                    subjectKind: row.rec_subjectKind,
                    quotaScope: row.rec_quotaScope,
                    quotaScopeId: row.rec_quotaScopeId,
                    fetchedAt: row.rec_fetchedAt === null ? null : new Date(Number(row.rec_fetchedAt)),
                    staleAfterMs: row.rec_staleAfterMs === null ? null : Number(row.rec_staleAfterMs),
                };
                try {
                    assertQualifiedUsageOwnership({
                        ref: slot.binding!.source.ref,
                        providerAccountId: slot.binding!.providerAccountId,
                        providerOrganizationId: slot.binding!.providerOrganizationId,
                        recordProviderId: witness.providerId,
                        recordAccountSubjectId: witness.accountSubjectId,
                        recordSubjectKind: witness.subjectKind,
                        recordQuotaScope: witness.quotaScope,
                        recordQuotaScopeId: witness.quotaScopeId,
                    });
                    slot.resolvedSource = {
                        source: mapQualifiedSourceRow(slot.sourceRow!),
                        recordId,
                        providerAccountId: witness.accountSubjectId,
                        fetchedAt: witness.fetchedAt?.getTime() ?? null,
                        staleAfterMs: witness.staleAfterMs,
                    };
                } catch (error) {
                    if (error instanceof ConnectedServiceUsageSourceBindingError && error.kind === 'unavailable') {
                        slot.settled = { status: 'fulfilled', value: { source: null } };
                    } else if (error instanceof ConnectedServiceUsageSourceOwnershipError) {
                        slot.settled = { status: 'fulfilled', value: { source: { status: 'ownership_unproven' } } };
                    } else {
                        slot.settled = { status: 'rejected', reason: error };
                    }
                    continue;
                }
            }

            try {
                slot.current = admitQualifiedProviderAccountUsageRows(admittedRows, {
                    accountId,
                    source: slot.resolvedSource?.source,
                    readAccountAdmission,
                });
            } catch (error) {
                slot.settled = { status: 'rejected', reason: error };
                continue;
            }

            if (!slot.query.includeCoverage) {
                slot.settled = {
                    status: 'fulfilled',
                    value: { source: slot.resolvedSource, current: slot.current, summary: undefined },
                };
            } else if (slot.current.status !== 'resolved') {
                slot.summary = slot.current;
                slot.settled = {
                    status: 'fulfilled',
                    value: slot.query.projection
                        ? { source: slot.resolvedSource, current: slot.current, summary: slot.summary, projection: slot.current }
                        : { source: slot.resolvedSource, current: slot.current, summary: slot.summary },
                };
            }
        }

        // 4. Batch day-summary and missing-day coverage reads for resolved coverage queries.
        const coverageSlots = slots.filter(slot => !slot.settled && slot.query.includeCoverage && slot.current?.status === 'resolved');
        if (coverageSlots.length > 0) {
            const summaryInputs: ProviderAccountUsageDaySummaryBatchQueryInput[] = coverageSlots.map(slot => {
                const maintenance = 'maintenance' in slot.query && slot.query.maintenance;
                const record = (slot.current as Extract<QualifiedProviderAccountUsageAdmission, { status: 'resolved' }>).record;
                const indexedPendingDays = Array.isArray(record.metadata?.daySummaryPendingDays)
                    ? record.metadata.daySummaryPendingDays
                    : null;
                return {
                    recordId: slot.recordId!,
                    range: slot.query.range,
                    indexedPendingDays,
                    ...(maintenance
                        ? { includeMissingDays: true, requireClockBounds: true, requireCompact: true }
                        : { includeCoverage: true }),
                };
            });
            const summaryResults = await readProviderAccountUsageDaySummariesBatch({ accountId, queries: summaryInputs }, tx);
            for (let idx = 0; idx < coverageSlots.length; idx += 1) {
                const slot = coverageSlots[idx]!;
                const dayResult = summaryResults[idx]!;
                const record = (slot.current as Extract<QualifiedProviderAccountUsageAdmission, { status: 'resolved' }>).record;
                if (dayResult.status === 'rejected') {
                    if (dayResult.reason instanceof ProviderAccountUsagePayloadInvariantError) {
                        slot.summary = { status: 'storage_mode_mismatch' };
                    } else {
                        slot.settled = { status: 'rejected', reason: dayResult.reason };
                        continue;
                    }
                } else {
                    const summaries = [
                        ...dayResult.value.summaries,
                        ...dayResult.value.missingDays.flatMap(day => day.precedingSummary ? [day.precedingSummary] : []),
                    ];
                    slot.summary = summaries.some(day => !daySummaryMatchesRecord(day.payload, record, day.dayStartAtMs))
                        ? { status: 'storage_mode_mismatch' }
                        : { status: 'resolved', ...dayResult.value };
                }

                if (!slot.query.projection) {
                    slot.settled = {
                        status: 'fulfilled',
                        value: { source: slot.resolvedSource, current: slot.current!, summary: slot.summary },
                    };
                } else if (slot.summary.status !== 'resolved') {
                    slot.settled = {
                        status: 'fulfilled',
                        value: { source: slot.resolvedSource, current: slot.current!, summary: slot.summary, projection: slot.summary },
                    };
                }
            }
        }

        // 5. Batch page-projection prefix/tail validation for resolved projection queries.
        const projectionSlots = slots.filter(slot =>
            !slot.settled && slot.query.projection !== undefined && slot.current?.status === 'resolved' && slot.summary?.status === 'resolved');
        if (projectionSlots.length > 0) {
            const batchProjectionSlots: Slot[] = [];
            for (const slot of projectionSlots) {
                const record = (slot.current as Extract<QualifiedProviderAccountUsageAdmission, { status: 'resolved' }>).record;
                if (record.metadata?.pageProjection && !projectionMatchesMode(record.metadata.pageProjection, record)) {
                    slot.settled = {
                        status: 'fulfilled',
                        value: {
                            source: slot.resolvedSource,
                            current: slot.current!,
                            summary: slot.summary!,
                            projection: { status: 'storage_mode_mismatch' },
                        },
                    };
                } else {
                    batchProjectionSlots.push(slot);
                }
            }
            if (batchProjectionSlots.length > 0) {
                const projectionResults = await readProviderAccountUsagePageProjectionsBatch({
                    accountId,
                    queries: batchProjectionSlots.map(slot => ({
                        recordId: slot.recordId!,
                        projection: slot.query.projection,
                        admittedProjection: (slot.current as Extract<QualifiedProviderAccountUsageAdmission, { status: 'resolved' }>).record.metadata?.pageProjection,
                    })),
                }, tx);
                for (let idx = 0; idx < batchProjectionSlots.length; idx += 1) {
                    const slot = batchProjectionSlots[idx]!;
                    const projResult = projectionResults[idx]!;
                    let projection: QualifiedUsageBatchQueryProjectionResult;
                    if (projResult.status === 'rejected') {
                        if (!(projResult.reason instanceof ProviderAccountUsagePayloadInvariantError)) {
                            slot.settled = { status: 'rejected', reason: projResult.reason };
                            continue;
                        }
                        projection = { status: 'storage_mode_mismatch' };
                    } else {
                        projection = { status: 'resolved', ...projResult.value };
                    }
                    slot.settled = {
                        status: 'fulfilled',
                        value: {
                            source: slot.resolvedSource,
                            current: slot.current!,
                            summary: slot.summary!,
                            projection,
                        },
                    };
                }
            }
        }

        return slots.map(slot => slot.settled!);
    });
}

/** Account/source admission and exact day coverage precede opaque summary publication. */
export async function writeQualifiedProviderAccountUsageDaySummary(params: Readonly<{ accountId: string }> & ReturnType<typeof ProviderAccountUsageDaySummaryWriteV1Schema.parse>) {
    return await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [params.accountId], { intent: 'content' });
        const content = params.payload.content;
        const write: AccountScopedWrite | undefined = content.t === "encrypted"
            ? { kind: "provider_account_usage_day_summary", ciphertext: content.c } : undefined;
        const admitted = await admitQualifiedProviderAccountUsageRecordInTx(tx, params, { write });
        if (admitted.status !== 'resolved') return admitted.status;
        if (!daySummaryMatchesRecord(params.payload, admitted.record, params.dayStartAtMs)) return 'storage_mode_mismatch' as const;
        const { accountId, ...value } = params;
        const outcome = await writeProviderAccountUsageDaySummary({ accountId, value }, tx);
        if (outcome === 'written') publishUsageRecordChange(tx, { accountId, recordId: value.recordId, dayStartAtMs: value.dayStartAtMs });
        return outcome;
    }, { isolationLevel: 'ReadCommitted' });
}

/** Derived B materialization; accepted history and qualified source admission remain authoritative. */
export async function writeQualifiedProviderAccountUsagePageProjection(params: Readonly<{ accountId: string }> & ReturnType<typeof ProviderAccountUsagePageProjectionWriteV1Schema.parse>) {
    return await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [params.accountId], { intent: 'content' });
        const write: AccountScopedWrite | undefined = params.content.t === "encrypted"
            ? { kind: "provider_account_usage_page_projection", ciphertext: params.content.c } : undefined;
        const admitted = await admitQualifiedProviderAccountUsageRecordInTx(tx, params, { includePageProjection: true, captureCurrentGuard: true, write });
        if (admitted.status !== 'resolved') return admitted.status;
        if (!projectionMatchesMode(params, admitted.record)) return 'storage_mode_mismatch' as const;
        const { accountId, ...value } = params;
        if (!admitted.capturedRecord) throw new ProviderAccountUsagePayloadInvariantError('Missing admitted usage record guard');
        const projection = await writeProviderAccountUsagePageProjection({ accountId, value }, tx, admitted.capturedRecord);
        if (!projection) return 'projection_conflict' as const;
        // A no-op can retain another writer's ciphertext. Acknowledge the
        // actual stored representation returned by the same admitted write,
        // without transferring its multi-MB metadata through Prisma again.
        const submittedCoverage = projection.recordId === value.recordId && projection.encoding === value.encoding
            && projection.demand.range.startAtMs === value.demand.range.startAtMs
            && projection.demand.range.endAtMs === value.demand.range.endAtMs
            && projection.observationCount === value.observationCount
            && projection.frontier?.id === value.frontier?.id
            && projection.frontier?.observedAtMs === value.frontier?.observedAtMs;
        // A concurrently retained wider document is not held by this producer.
        return { status: 'written' as const, projection: submittedCoverage ? projection : null };
    }, { /* Account mode admission and the full-content parent CAS protect the projection. */ isolationLevel: 'ReadCommitted' });
}

export async function deleteQualifiedProviderAccountUsageRecord(
    params: Readonly<{ accountId: string; recordId: string }>,
): Promise<"deleted" | "not_found" | "storage_mode_mismatch"> {
    return await inTx(async (tx) => {
        const admitted = await admitQualifiedProviderAccountUsageRecordInTx(
            tx,
            params,
            { includePageProjection: false, requireRevisionedCredentials: true },
        );
        if (admitted.status !== "resolved") return admitted.status;
        return await deleteProviderAccountUsageRecord(params, tx);
    }, { /* The keyed delete and its FK cascades are atomic; no prior value is written back. */ isolationLevel: "ReadCommitted" });
}

export async function clearQualifiedConnectedAccountUsageForAccountInTx(
    tx: QualifiedUsageStorage,
    params: Readonly<{ accountId: string }>,
): Promise<Readonly<{
    deletedSources: number;
    deletedRecords: number;
}>> {
    const deletedSources = await tx.connectedServiceUsageSource.deleteMany({
        where: { accountId: params.accountId },
    });
    const deletedRecords =
        await deleteProviderAccountUsageRecordsForAccount(params, tx);
    return {
        deletedSources: deletedSources.count,
        deletedRecords,
    };
}

export async function requestQualifiedProviderAccountUsageRefresh(
    params: Readonly<{ accountId: string; recordId: string }>,
): Promise<"written" | "not_found" | "storage_mode_mismatch"> {
    return await inTx(async (tx) => {
        const admitted = await admitQualifiedProviderAccountUsageRecordInTx(
            tx,
            params,
            { includePageProjection: false, requireRevisionedCredentials: true },
        );
        if (admitted.status !== "resolved") return admitted.status;
        return await requestProviderAccountUsageRefreshAndNotify(tx, params);
    }, { /* Refresh changes one scalar atomically and publishes only after a successful update. */ isolationLevel: "ReadCommitted" });
}

async function requestProviderAccountUsageRefreshAndNotify(
    tx: Tx,
    params: Readonly<{ accountId: string; recordId: string }>,
) {
    const result = await requestProviderAccountUsageRefresh(params, tx);
    if (result === 'written') {
        await markAccountChanged(tx, { accountId: params.accountId,
            ...buildProviderAccountUsageRefreshChangeV1(params.recordId) });
    }
    return result;
}

async function readFirstQualifiedSourceForRef(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        allowLegacyUnfencedCredential?: boolean;
    }>,
    storage?: QualifiedUsageStorage,
) {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    const qualifiedIdentityDigest =
        createQualifiedConnectedAccountIdentityDigest(ref);
    try {
        const readInStorage = async (tx: QualifiedUsageStorage): Promise<
            ExactQualifiedConnectedServiceUsageSource | QualifiedConnectedAccountUsageOwnershipRefusal | Readonly<{ status: 'no_usage_observed' }>
        > => {
            const binding = await resolveQualifiedCredential(tx, {
                accountId: params.accountId,
                ref,
                allowLegacyUnfencedCredential:
                    params.allowLegacyUnfencedCredential,
            });
            // Account-level quota reads remain owned by the current credential
            // and provider subject. A stored group generation is provenance;
            // exact group-context reads validate it separately.
            const rows = await tx.connectedServiceUsageSource.findMany({
                where: {
                    accountId: params.accountId,
                    qualifiedIdentityDigest,
                    credentialId: binding.credential.id,
                    bindingKind: {
                        in: ["account", "profile", "group_member"],
                    },
                },
                include: {
                    credential: {
                        select: {
                            id: true,
                            accountId: true,
                            servicePluginId: true,
                            serviceLocalId: true,
                            qualifiedServiceDigest: true,
                            connectedAccountId: true,
                            qualifiedIdentityDigest: true,
                        },
                    },
                    providerAccountUsageRecord: {
                        select: {
                            providerId: true,
                            accountSubjectId: true,
                            subjectKind: true,
                            quotaScope: true,
                            quotaScopeId: true,
                            fetchedAt: true,
                            staleAfterMs: true,
                        },
                    },
                },
                orderBy: [
                    { bindingKind: "asc" },
                    { updatedAt: "desc" },
                    { id: "asc" },
                ],
            });
            let ownershipUnproven = false;
            for (const row of rows) {
                const record = row.providerAccountUsageRecord;
                try {
                    assertQualifiedUsageOwnership({
                        ref,
                        providerAccountId: binding.providerAccountId,
                        providerOrganizationId: binding.providerOrganizationId,
                        recordProviderId: record.providerId,
                        recordAccountSubjectId: record.accountSubjectId,
                        recordSubjectKind: record.subjectKind,
                        recordQuotaScope: record.quotaScope,
                        recordQuotaScopeId: record.quotaScopeId,
                    });
                } catch (error) {
                    if (
                        error instanceof ConnectedServiceUsageSourceOwnershipError
                    ) {
                        ownershipUnproven = true;
                        continue;
                    }
                    throw error;
                }
                return {
                    source: mapQualifiedSourceRow(row),
                    recordId: row.providerAccountUsageRecordId,
                    providerAccountId: record.accountSubjectId,
                    fetchedAt: record.fetchedAt?.getTime() ?? null,
                    staleAfterMs: record.staleAfterMs,
                };
            }
            if (ownershipUnproven) return { status: 'ownership_unproven' };
            const refusal = await readQualifiedUsageOwnershipRefusal(tx, {
                accountId: params.accountId,
                qualifiedIdentityDigest,
                credentialId: binding.credential.id,
            });
            if (refusal) return refusal;
            // Credential binding succeeded, but no matching provider observation exists yet.
            return { status: 'no_usage_observed' as const };
        };
        return await (storage ? readInStorage(storage) : inReadSnapshot(readInStorage));
    } catch (error) {
        if (
            error instanceof ConnectedServiceUsageSourceBindingError
            && error.kind === "unavailable"
        ) {
            return null;
        }
        if (
            error instanceof ConnectedServiceUsageSourceOwnershipError
        ) {
            return { status: 'ownership_unproven' as const };
        }
        throw error;
    }
}

export async function readQualifiedConnectedAccountUsageRecord(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<StoredProviderAccountUsageRecord | null> {
    const resolved =
        await readQualifiedConnectedAccountUsageRecordWithSource(params);
    return resolved.status === "resolved" ? resolved.record : null;
}

export async function readQualifiedConnectedAccountUsageRecordWithSource(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<QualifiedConnectedAccountUsageRecordWithSource> {
    const [result] = await readQualifiedConnectedAccountUsageRecordsWithSources({ accountId: params.accountId, refs: [params.ref] });
    if (result!.status === 'rejected') throw result!.reason;
    return result!.value;
}

type QualifiedConnectedAccountUsageRecordWithSource = Readonly<{
    status: "resolved";
    sourceResolution: QualifiedConnectedServiceUsageSourceResolutionV4;
    record: StoredProviderAccountUsageRecord;
}> | Readonly<{ status: "not_found" }> | Readonly<{ status: "no_usage_observed" }> | QualifiedConnectedAccountUsageOwnershipRefusal | Readonly<{ status: "storage_mode_mismatch" }>;

/**
 * Reads the released V2 quota projection through the canonical PAU admission
 * owner. The adapter keeps the historical not-found surface while preserving
 * typed ownership and storage-mode refusals so routes cannot restore a
 * released snapshot after canonical admission refuses its source.
 */
export async function readLegacyConnectedServiceQuotaCompatibilityRecordWithSource(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<Readonly<{
    status: "resolved";
    sourceResolution: ExactQualifiedConnectedServiceUsageSource;
    record: StoredProviderAccountUsageRecord;
}> | Readonly<{ status: "not_found" }> | QualifiedConnectedAccountUsageOwnershipRefusal | Readonly<{ status: "storage_mode_mismatch" }>> {
    return await inReadSnapshot(async (tx) => {
        const source = await readFirstQualifiedSourceForRef({
            ...params,
            allowLegacyUnfencedCredential: true,
        }, tx);
        if (source && 'status' in source && source.status === 'ownership_unproven') return source;
        if (!source || "status" in source) return { status: "not_found" as const };
        const admitted = await admitQualifiedProviderAccountUsageRecordInTx(
            tx,
            {
                accountId: params.accountId,
                ...source,
            },
        );
        if (admitted.status !== "resolved") return admitted;
        return {
            status: "resolved" as const,
            sourceResolution: source,
            record: admitted.record,
        };
    });
}

export async function readQualifiedConnectedAccountQuota(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
) {
    const [result] = await readQualifiedConnectedAccountQuotasBatch({ accountId: params.accountId, refs: [params.ref] });
    if (result!.status === 'rejected') throw result!.reason;
    return result!.value;
}

export async function readQualifiedConnectedAccountQuotasBatch(params: Readonly<{
    accountId: string; refs: readonly QualifiedConnectedAccountRef[];
}>) {
    const results = await readQualifiedConnectedAccountUsageRecordsWithSources(params);
    return results.map((result, index) => {
        if (result.status === 'rejected') return result;
        try {
            return { status: 'fulfilled' as const, value: projectQualifiedConnectedAccountQuota(params.refs[index]!, result.value) };
        } catch (reason) {
            return { status: 'rejected' as const, reason };
        }
    });
}

/** Admit each requested credential and its quota record together in the caller's read snapshot. */
export async function readQualifiedConnectedAccountUsageRecordsWithSources(
    params: Readonly<{ accountId: string; refs: readonly QualifiedConnectedAccountRef[] }>,
    storage?: Pick<Tx, '$queryRaw'>,
): Promise<PromiseSettledResult<QualifiedConnectedAccountUsageRecordWithSource>[]> {
    if (!params.refs.length) return [];
    const read = async (tx: Pick<Tx, '$queryRaw'>): Promise<PromiseSettledResult<QualifiedConnectedAccountUsageRecordWithSource>[]> => {
        const rows = await readQualifiedConnectedAccountQuotaBatchRows(tx, params);
        const byDigest = new Map<string, typeof rows>();
        for (const row of rows) {
            if (!row.credQualifiedIdentityDigest) continue;
            const group = byDigest.get(row.credQualifiedIdentityDigest) ?? [];
            group.push(row);
            byDigest.set(row.credQualifiedIdentityDigest, group);
        }
        return params.refs.map(ref => {
            try {
                const candidates = byDigest.get(createQualifiedConnectedAccountIdentityDigest(ref)) ?? [];
                const first = candidates[0];
                if (!first?.credId || !first.credAccountId || !first.credServicePluginId || !first.credServiceLocalId
                    || !first.credQualifiedServiceDigest || !first.credConnectedAccountId || !first.credQualifiedIdentityDigest) {
                    return { status: 'fulfilled' as const, value: { status: 'not_found' as const } };
                }
                const binding = resolveQualifiedCredentialRow({ id: first.credId, accountId: first.credAccountId,
                    servicePluginId: first.credServicePluginId, serviceLocalId: first.credServiceLocalId,
                    qualifiedServiceDigest: first.credQualifiedServiceDigest, connectedAccountId: first.credConnectedAccountId,
                    qualifiedIdentityDigest: first.credQualifiedIdentityDigest,
                    metadata: typeof first.credMetadata === 'string' ? JSON.parse(first.credMetadata) : first.credMetadata }, { ref });
                let ownershipUnproven = false;
                for (const row of candidates) {
                    const sourceRow = readRawQualifiedUsageSourceRow(row);
                    if (!sourceRow) continue;
                    try {
                        assertQualifiedUsageOwnership({ ref, providerAccountId: binding.providerAccountId,
                            providerOrganizationId: binding.providerOrganizationId, recordProviderId: sourceRow.providerAccountUsageRecord.providerId,
                            recordAccountSubjectId: sourceRow.providerAccountUsageRecord.accountSubjectId,
                            recordSubjectKind: sourceRow.providerAccountUsageRecord.subjectKind,
                            recordQuotaScope: sourceRow.providerAccountUsageRecord.quotaScope,
                            recordQuotaScopeId: sourceRow.providerAccountUsageRecord.quotaScopeId });
                    } catch (error) {
                        if (!(error instanceof ConnectedServiceUsageSourceOwnershipError)) throw error;
                        ownershipUnproven = true;
                        continue;
                    }
                    // This is the same stored identity validation used by record-id admission.
                    const source = mapQualifiedSourceRow(sourceRow);
                    const admitted = admitQualifiedProviderAccountUsageRows([row], { accountId: params.accountId, source });
                    if (admitted.status !== 'resolved') return { status: 'fulfilled' as const, value: admitted };
                    return { status: 'fulfilled', value: {
                        status: 'resolved',
                        sourceResolution: { source, recordId: admitted.record.recordId,
                            providerAccountId: sourceRow.providerAccountUsageRecord.accountSubjectId,
                            fetchedAt: admitted.record.fetchedAt, staleAfterMs: admitted.record.staleAfterMs },
                        record: admitted.record,
                    } };
                }
                return { status: 'fulfilled' as const, value: { status: ownershipUnproven || first.refusalId
                    ? 'ownership_unproven' as const : 'no_usage_observed' as const } };
            } catch (error) {
                if (error instanceof ConnectedServiceUsageSourceBindingError && error.kind === 'unavailable') {
                    return { status: 'fulfilled' as const, value: { status: 'not_found' as const } };
                }
                return { status: 'rejected' as const, reason: error };
            }
        });
    };
    return await (storage ? read(storage) : inReadSnapshot(read));
}

function projectQualifiedConnectedAccountQuota(
    ref: QualifiedConnectedAccountRef,
    resolved: QualifiedConnectedAccountUsageRecordWithSource,
) {
    if (resolved.status !== "resolved") return resolved;
    const { record, sourceResolution } = resolved;
    const metadata = {
        fetchedAt:
            record.fetchedAt
            ?? record.snapshot?.fetchedAtMs
            ?? 0,
        staleAfterMs:
            record.staleAfterMs
            ?? record.snapshot?.staleAfterMs
            ?? 0,
        status: record.status === "unavailable"
            || record.status === "estimated"
            || record.status === "error"
            ? record.status
            : "ok" as const,
        ...(record.refreshRequestedAt !== undefined
            ? { refreshRequestedAt: record.refreshRequestedAt }
            : {}),
    };
    if (record.payloadMode === "sealed_account_scoped_v1") {
        if (!record.sealedPayload) return null;
        return {
            ref,
            sourceResolution,
            content: projectSealedProviderAccountUsageContentV4(record.sealedPayload),
            metadata,
        };
    }
    if (!record.snapshot) return null;
    const quota =
        projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4({
        ref,
        snapshot: record.snapshot,
    });
    return {
        ref,
        sourceResolution,
        content: {
            t: "plain" as const,
            v: quota,
        },
        metadata,
    };
}

async function unlinkQualifiedConnectedAccountQuotaWithCredentialAdmission(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
        allowLegacyUnfencedCredential?: boolean;
    }>,
): Promise<"removed" | "not_found" | "storage_mode_mismatch"> {
    const ref = QualifiedConnectedAccountRefSchema.parse(params.ref);
    const qualifiedIdentityDigest =
        createQualifiedConnectedAccountIdentityDigest(ref);
    return await inTx(async (tx) => {
        let binding: Awaited<ReturnType<typeof resolveQualifiedCredential>>;
        try {
            binding = await resolveQualifiedCredential(tx, {
                accountId: params.accountId,
                ref,
                allowLegacyUnfencedCredential:
                    params.allowLegacyUnfencedCredential,
            });
        } catch (error) {
            if (
                error instanceof ConnectedServiceUsageSourceBindingError
                && error.kind === "unavailable"
            ) {
                return "not_found";
            }
            throw error;
        }
        const rows = await tx.connectedServiceUsageSource.findMany({
            where: {
                accountId: params.accountId,
                qualifiedIdentityDigest,
            },
            select: {
                id: true,
                accountId: true,
                servicePluginId: true,
                serviceLocalId: true,
                qualifiedServiceDigest: true,
                connectedAccountId: true,
                qualifiedIdentityDigest: true,
                credentialId: true,
                providerAccountUsageRecordId: true,
                bindingKind: true,
                groupId: true,
                groupGeneration: true,
            },
        });
        if (rows.length === 0) return "not_found";
        const admittedRecordIds = [...new Set(rows.map((row) => row.providerAccountUsageRecordId))];
        const admissionRowsByRecordId = await readQualifiedProviderAccountUsageAdmissionRowsBatchInTx(tx, {
            accountId: params.accountId,
            recordIds: admittedRecordIds,
        }, { includePageProjection: false, addressedSource: false });
        let accountAdmission: ReturnType<typeof readQualifiedUsageAccountAdmission> | undefined;
        const readAccountAdmission: typeof readQualifiedUsageAccountAdmission = row =>
            accountAdmission ??= readQualifiedUsageAccountAdmission(row);
        for (const recordId of admittedRecordIds) {
            const admitted = admitQualifiedProviderAccountUsageRows(
                admissionRowsByRecordId.get(recordId) ?? [],
                { accountId: params.accountId, readAccountAdmission },
            );
            if (admitted.status !== "resolved") return admitted.status;
        }
        for (const row of rows) {
            const source = mapQualifiedSourceRow({ ...row, credential: binding.credential });
            if (!qualifiedConnectedAccountRefsEqual(source.ref, ref)) {
                throw new ConnectedServiceUsageSourceBindingError(
                    "Stored qualified Connected Account usage source does not match its unlink identity",
                );
            }
        }
        let deletedCount = 0;
        for (const chunk of portableQueryChunks({ values: rows.map((row) => row.id), bindingsPerValue: 1, fixedBindings: 1 })) {
            const deleted = await tx.connectedServiceUsageSource.deleteMany({
                where: {
                    accountId: params.accountId,
                    id: { in: [...chunk] },
                },
            });
            deletedCount += deleted.count;
        }
        if (deletedCount !== rows.length) {
            throw new ConnectedServiceUsageSourceBindingError(
                "Qualified Connected Account usage sources changed during unlink",
            );
        }
        return "removed";
    }, { /* Exact source IDs and the affected-row check protect unlink without replacing shared usage. */ isolationLevel: "ReadCommitted" });
}

export async function unlinkQualifiedConnectedAccountQuota(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<"removed" | "not_found" | "storage_mode_mismatch"> {
    return await unlinkQualifiedConnectedAccountQuotaWithCredentialAdmission(
        params,
    );
}

export async function unlinkLegacyConnectedServiceQuotaCompatibilitySource(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<"removed" | "not_found" | "storage_mode_mismatch"> {
    return await unlinkQualifiedConnectedAccountQuotaWithCredentialAdmission({
        ...params,
        allowLegacyUnfencedCredential: true,
    });
}

export async function requestQualifiedConnectedAccountQuotaRefresh(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<"written" | "not_found" | "no_usage_observed" | "ownership_unproven" | "storage_mode_mismatch"> {
    return await inTx(async (tx) => {
        const source = await readFirstQualifiedSourceForRef(params, tx);
        if (!source) return "not_found";
        if ("status" in source) return source.status;
        const admitted = await admitQualifiedProviderAccountUsageRecordInTx(tx, {
            accountId: params.accountId,
            ...source,
        });
        if (admitted.status !== "resolved") return admitted.status;
        return await requestProviderAccountUsageRefreshAndNotify(tx, {
            accountId: params.accountId,
            recordId: source.recordId,
        });
    }, { /* The admitted source selects an atomic scalar refresh, not a read-modify-write. */ isolationLevel: "ReadCommitted" });
}


export async function requestLegacyConnectedServiceQuotaCompatibilityRefresh(
    params: Readonly<{
        accountId: string;
        ref: QualifiedConnectedAccountRef;
    }>,
): Promise<"written" | "not_found" | "ownership_unproven" | "storage_mode_mismatch"> {
    return await inTx(async (tx) => {
        const source = await readFirstQualifiedSourceForRef({
            ...params,
            allowLegacyUnfencedCredential: true,
        }, tx);
        if (source && 'status' in source && source.status === 'ownership_unproven') return source.status;
        if (!source || "status" in source) return "not_found";
        const admitted = await admitQualifiedProviderAccountUsageRecordInTx(tx, {
            accountId: params.accountId,
            ...source,
        });
        if (admitted.status !== "resolved") return admitted.status;
        return await requestProviderAccountUsageRefreshAndNotify(tx, {
            accountId: params.accountId,
            recordId: source.recordId,
        });
    }, { /* The legacy source adapter uses the same atomic refresh owner. */ isolationLevel: "ReadCommitted" });
}
type QualifiedProviderAccountUsageAdmission =
    | Readonly<{
        status: "resolved";
        record: StoredProviderAccountUsageRecord;
        sources: QualifiedConnectedServiceUsageSourceV4[];
        capturedRecord?: CapturedProviderAccountUsageRecord;
    }>
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "storage_mode_mismatch" }>;


async function admitQualifiedProviderAccountUsageRecordInTx(
    tx: QualifiedUsageStorage,
    params: Readonly<{ accountId: string; recordId: string; source?: QualifiedConnectedServiceUsageSourceV4 }>,
    options?: Readonly<{ includePageProjection?: boolean; requireRevisionedCredentials?: boolean; captureCurrentGuard?: boolean; write?: AccountScopedWrite }>,
): Promise<QualifiedProviderAccountUsageAdmission> {
    const rows = await readQualifiedProviderAccountUsageAdmissionRowsInTx(tx, params,
        { includePageProjection: options?.includePageProjection ?? false, addressedSource: params.source !== undefined, checkWritePolicy: options?.write !== undefined });
    const admitted = admitQualifiedProviderAccountUsageRows(rows, params, options);
    if (admitted.status === "resolved" && options?.write) {
        const account = rows[0];
        if (!account || account.accountScopedWriteV2AtMs === undefined || !areAccountScopedWritesAllowedForFencedRow({
            encryptionMode: account.accountEncryptionMode,
            accountScopedWriteV2At: account.accountScopedWriteV2AtMs === null ? null : new Date(Number(account.accountScopedWriteV2AtMs)),
        }, [options.write])) return { status: "storage_mode_mismatch" };
    }
    return admitted;
}

function buildAccountOnlyAdmissionRow(accountRow: RawAdmittedUsageRow): RawAdmittedUsageRow {
    return {
        accountPublicKey: accountRow.accountPublicKey,
        accountEncryptionMode: accountRow.accountEncryptionMode,
        accountContentPublicKey: accountRow.accountContentPublicKey,
        accountContentPublicKeySig: accountRow.accountContentPublicKeySig,
        ...(accountRow.accountScopedWriteV2AtMs !== undefined
            ? { accountScopedWriteV2AtMs: accountRow.accountScopedWriteV2AtMs }
            : {}),
        rec_accountId: null,
        rec_recordId: null,
        rec_payloadMode: null,
        rec_status: null,
        rec_staleAfterMs: null,
        rec_recordKeyJson: null,
        rec_snapshot: null,
        rec_sealedPayload: null,
        rec_fetchedAt: null,
        rec_refreshRequestedAt: null,
        rec_metadata: null,
        rec_pageProjection: null,
        rec_providerId: null,
        rec_accountSubjectId: null,
        rec_subjectKind: null,
        rec_quotaScope: null,
        rec_quotaScopeId: null,
        sourceId: null,
        sourceAccountId: null,
        sourceServicePluginId: null,
        sourceServiceLocalId: null,
        sourceQualifiedServiceDigest: null,
        sourceConnectedAccountId: null,
        sourceQualifiedIdentityDigest: null,
        sourceCredentialId: null,
        sourceBindingKind: null,
        sourceGroupId: null,
        sourceGroupGeneration: null,
        credId: null,
        credAccountId: null,
        credServicePluginId: null,
        credServiceLocalId: null,
        credQualifiedServiceDigest: null,
        credConnectedAccountId: null,
        credQualifiedIdentityDigest: null,
        credMetadata: null,
    };
}

async function readQualifiedProviderAccountUsageAdmissionRowsBatchInTx(
    tx: QualifiedUsageStorage,
    params: Readonly<{ accountId: string; recordIds: readonly string[] }>,
    options: Readonly<{ includePageProjection: boolean; addressedSource: boolean; checkWritePolicy?: boolean }>,
): Promise<Map<string, readonly RawAdmittedUsageRow[]>> {
    const rowsByRecordId = new Map<string, RawAdmittedUsageRow[]>();
    const uniqueRecordIds = [...new Set(params.recordIds)];
    if (!uniqueRecordIds.length) return rowsByRecordId;

    const recordCols = buildProviderAccountUsageRecordRawSelectColumns(
        'r',
        options,
        'rec_',
    );
    const writePolicyColumn = options.checkWritePolicy
        ? prismaRuntime.sql`${usageObservedAtMs(prismaRuntime.sql`a.${sqlName('accountScopedWriteV2At')}`)} AS ${sqlName('accountScopedWriteV2AtMs')},`
        : prismaRuntime.empty;

    let accountRow: RawAdmittedUsageRow | undefined;
    for (const chunk of portableQueryChunks({ values: uniqueRecordIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const recordIdCondition = chunk.length === 1
            ? prismaRuntime.sql`r.${sqlName('recordId')} = ${chunk[0]!}`
            : prismaRuntime.sql`r.${sqlName('recordId')} IN (${prismaRuntime.join(chunk)})`;
        const fetched = options.addressedSource
            ? await tx.$queryRaw<RawAdmittedUsageRow[]>(prismaRuntime.sql`SELECT
                a.${sqlName('publicKey')} AS ${sqlName('accountPublicKey')},
                a.${sqlName('encryptionMode')} AS ${sqlName('accountEncryptionMode')},
                a.${sqlName('contentPublicKey')} AS ${sqlName('accountContentPublicKey')},
                a.${sqlName('contentPublicKeySig')} AS ${sqlName('accountContentPublicKeySig')},
                ${writePolicyColumn}
                ${recordCols},
                r.${sqlName('providerId')} AS ${sqlName('rec_providerId')},
                r.${sqlName('accountSubjectId')} AS ${sqlName('rec_accountSubjectId')},
                r.${sqlName('subjectKind')} AS ${sqlName('rec_subjectKind')},
                r.${sqlName('quotaScope')} AS ${sqlName('rec_quotaScope')},
                r.${sqlName('quotaScopeId')} AS ${sqlName('rec_quotaScopeId')},
                NULL AS ${sqlName('sourceId')},
                NULL AS ${sqlName('sourceAccountId')},
                NULL AS ${sqlName('sourceServicePluginId')},
                NULL AS ${sqlName('sourceServiceLocalId')},
                NULL AS ${sqlName('sourceQualifiedServiceDigest')},
                NULL AS ${sqlName('sourceConnectedAccountId')},
                NULL AS ${sqlName('sourceQualifiedIdentityDigest')},
                NULL AS ${sqlName('sourceCredentialId')},
                NULL AS ${sqlName('sourceBindingKind')},
                NULL AS ${sqlName('sourceGroupId')},
                NULL AS ${sqlName('sourceGroupGeneration')},
                NULL AS ${sqlName('credId')},
                NULL AS ${sqlName('credAccountId')},
                NULL AS ${sqlName('credServicePluginId')},
                NULL AS ${sqlName('credServiceLocalId')},
                NULL AS ${sqlName('credQualifiedServiceDigest')},
                NULL AS ${sqlName('credConnectedAccountId')},
                NULL AS ${sqlName('credQualifiedIdentityDigest')},
                NULL AS ${sqlName('credMetadata')}
                FROM ${sqlName('Account')} a
                LEFT JOIN ${sqlName('ProviderAccountUsageRecord')} r
                    ON r.${sqlName('accountId')} = a.${sqlName('id')}
                    AND ${recordIdCondition}
                WHERE a.${sqlName('id')} = ${params.accountId}`)
            : await tx.$queryRaw<RawAdmittedUsageRow[]>(prismaRuntime.sql`SELECT
                a.${sqlName('publicKey')} AS ${sqlName('accountPublicKey')},
                a.${sqlName('encryptionMode')} AS ${sqlName('accountEncryptionMode')},
                a.${sqlName('contentPublicKey')} AS ${sqlName('accountContentPublicKey')},
                a.${sqlName('contentPublicKeySig')} AS ${sqlName('accountContentPublicKeySig')},
                ${writePolicyColumn}
                ${recordCols},
                r.${sqlName('providerId')} AS ${sqlName('rec_providerId')},
                r.${sqlName('accountSubjectId')} AS ${sqlName('rec_accountSubjectId')},
                r.${sqlName('subjectKind')} AS ${sqlName('rec_subjectKind')},
                r.${sqlName('quotaScope')} AS ${sqlName('rec_quotaScope')},
                r.${sqlName('quotaScopeId')} AS ${sqlName('rec_quotaScopeId')},
                s.${sqlName('id')} AS ${sqlName('sourceId')},
                s.${sqlName('accountId')} AS ${sqlName('sourceAccountId')},
                s.${sqlName('service_plugin_id')} AS ${sqlName('sourceServicePluginId')},
                s.${sqlName('service_local_id')} AS ${sqlName('sourceServiceLocalId')},
                s.${sqlName('qualified_service_digest')} AS ${sqlName('sourceQualifiedServiceDigest')},
                s.${sqlName('connected_account_id')} AS ${sqlName('sourceConnectedAccountId')},
                s.${sqlName('qualified_identity_digest')} AS ${sqlName('sourceQualifiedIdentityDigest')},
                s.${sqlName('credential_id')} AS ${sqlName('sourceCredentialId')},
                s.${sqlName('bindingKind')} AS ${sqlName('sourceBindingKind')},
                s.${sqlName('groupId')} AS ${sqlName('sourceGroupId')},
                s.${sqlName('groupGeneration')} AS ${sqlName('sourceGroupGeneration')},
                c.${sqlName('id')} AS ${sqlName('credId')},
                c.${sqlName('accountId')} AS ${sqlName('credAccountId')},
                c.${sqlName('service_plugin_id')} AS ${sqlName('credServicePluginId')},
                c.${sqlName('service_local_id')} AS ${sqlName('credServiceLocalId')},
                c.${sqlName('qualified_service_digest')} AS ${sqlName('credQualifiedServiceDigest')},
                c.${sqlName('connected_account_id')} AS ${sqlName('credConnectedAccountId')},
                c.${sqlName('qualified_identity_digest')} AS ${sqlName('credQualifiedIdentityDigest')},
                ${usageJsonTextSql(prismaRuntime.sql`c.${sqlName('metadata')}`)} AS ${sqlName('credMetadata')}
                FROM ${sqlName('Account')} a
                LEFT JOIN ${sqlName('ProviderAccountUsageRecord')} r
                    ON r.${sqlName('accountId')} = a.${sqlName('id')}
                    AND ${recordIdCondition}
                LEFT JOIN ${sqlName('ConnectedServiceUsageSource')} s
                    ON s.${sqlName('accountId')} = r.${sqlName('accountId')}
                    AND s.${sqlName('providerAccountUsageRecordId')} = r.${sqlName('recordId')}
                    AND s.${sqlName('bindingKind')} IN ('account', 'profile', 'group_member')
                LEFT JOIN ${sqlName('ServiceAccountToken')} c
                    ON c.${sqlName('id')} = s.${sqlName('credential_id')}
                    AND c.${sqlName('accountId')} = s.${sqlName('accountId')}
                    AND c.${sqlName('qualified_service_digest')} = s.${sqlName('qualified_service_digest')}
                    AND c.${sqlName('qualified_identity_digest')} = s.${sqlName('qualified_identity_digest')}
                WHERE a.${sqlName('id')} = ${params.accountId}
                ORDER BY
                    r.${sqlName('recordId')} ASC,
                    s.${sqlName('qualified_service_digest')} ASC,
                    s.${sqlName('qualified_identity_digest')} ASC,
                    s.${sqlName('sourceKey')} ASC`);
        accountRow ??= fetched[0];
        for (const row of fetched) {
            if (row.rec_recordId === null) continue;
            let list = rowsByRecordId.get(row.rec_recordId);
            if (!list) {
                list = [];
                rowsByRecordId.set(row.rec_recordId, list);
            }
            list.push(row);
        }
    }

    const accountOnlyRows = accountRow ? [buildAccountOnlyAdmissionRow(accountRow)] : [];
    for (const recordId of uniqueRecordIds) {
        if (!rowsByRecordId.has(recordId)) rowsByRecordId.set(recordId, accountOnlyRows);
    }
    return rowsByRecordId;
}

async function readQualifiedProviderAccountUsageAdmissionRowsInTx(
    tx: QualifiedUsageStorage,
    params: Readonly<{ accountId: string; recordId: string }>,
    options: Readonly<{ includePageProjection: boolean; addressedSource: boolean; checkWritePolicy?: boolean }>,
): Promise<readonly RawAdmittedUsageRow[]> {
    const byRecordId = await readQualifiedProviderAccountUsageAdmissionRowsBatchInTx(
        tx,
        { accountId: params.accountId, recordIds: [params.recordId] },
        options,
    );
    return byRecordId.get(params.recordId) ?? [];
}

function readQualifiedUsageAccountAdmission(row: RawAdmittedUsageRow) {
    return deriveAccountEncryptionCurrentnessFromRow({
        publicKey: row.accountPublicKey,
        encryptionMode: row.accountEncryptionMode,
        contentPublicKey: row.accountContentPublicKey,
        contentPublicKeySig: row.accountContentPublicKeySig,
    });
}

function admitQualifiedProviderAccountUsageRows(
    rows: readonly RawAdmittedUsageRow[],
    params: Readonly<{
        accountId: string;
        source?: QualifiedConnectedServiceUsageSourceV4;
        readAccountAdmission?: typeof readQualifiedUsageAccountAdmission;
    }>,
    options?: Readonly<{ requireRevisionedCredentials?: boolean; captureCurrentGuard?: boolean }>,
): QualifiedProviderAccountUsageAdmission {
    // 1. Account mode first, as the encryption-mode authority.
    const first = rows[0];
    const currentness = first ? (params.readAccountAdmission ?? readQualifiedUsageAccountAdmission)(first) : null;
    if (currentness?.status !== "ready") {
        return { status: "storage_mode_mismatch" };
    }

    // 2. Source second (addressed snapshot reads already admitted this source).
    const admittedSources: Array<Readonly<{
        source: QualifiedConnectedServiceUsageSourceV4;
        credential: NonNullable<ReturnType<typeof readRawQualifiedUsageSourceRow>>['credential'] | null;
    }>> = params.source
        ? [{ source: params.source, credential: null }]
        : rows.flatMap(row => {
            const raw = readRawQualifiedUsageSourceRow(row);
            if (!raw) return [];
            const owned = projectOwnedQualifiedUsageSource(raw);
            return owned.map(source => ({ source, credential: raw.credential }));
        });
    if (admittedSources.length === 0) return { status: "not_found" };

    // 3. Record third (existence, then payloadMode vs Account encryptionMode).
    if (
        first.rec_accountId === null
        || first.rec_recordId === null
        || first.rec_payloadMode === null
        || first.rec_status === null
    ) {
        return { status: "not_found" };
    }
    const rawRecord = {
        accountId: first.rec_accountId,
        recordId: first.rec_recordId,
        recordKeyJson: first.rec_recordKeyJson,
        payloadMode: first.rec_payloadMode,
        status: first.rec_status,
        snapshot: first.rec_snapshot,
        sealedPayload: first.rec_sealedPayload,
        fetchedAt: first.rec_fetchedAt,
        staleAfterMs: first.rec_staleAfterMs,
        refreshRequestedAt: first.rec_refreshRequestedAt,
        metadata: first.rec_metadata,
        pageProjection: first.rec_pageProjection,
    };
    const capturedRecord = options?.captureCurrentGuard ? captureRawProviderAccountUsageRecordRow(rawRecord) : undefined;
    const record = capturedRecord?.record ?? parseRawProviderAccountUsageRecordRow(rawRecord);
    const expectedPayloadMode =
        currentness.currentness.encryptionMode === "plain"
            ? "plain_json_v1"
            : "sealed_account_scoped_v1";
    if (record.payloadMode !== expectedPayloadMode) {
        return { status: "storage_mode_mismatch" };
    }
    if (options?.requireRevisionedCredentials) {
        for (const { source, credential } of admittedSources) {
            try {
                resolveQualifiedCredentialRow(credential, { ref: source.ref });
            } catch (error) {
                if (
                    error instanceof ConnectedServiceUsageSourceBindingError
                    && error.kind === "unavailable"
                ) {
                    return { status: "not_found" };
                }
                throw error;
            }
        }
    }
    return { status: "resolved", record, sources: admittedSources.map(entry => entry.source),
        ...(capturedRecord ? { capturedRecord } : {}) };
}

function readRawQualifiedUsageSourceRow(row: RawAdmittedUsageRow) {
    if (
        row.sourceId === null
        || row.sourceAccountId === null
        || row.sourceServicePluginId === null
        || row.sourceServiceLocalId === null
        || row.sourceQualifiedServiceDigest === null
        || row.sourceConnectedAccountId === null
        || row.sourceQualifiedIdentityDigest === null
        || row.sourceCredentialId === null
        || row.sourceBindingKind === null
        || row.credId === null
        || row.credAccountId === null
        || row.credServicePluginId === null
        || row.credServiceLocalId === null
        || row.credQualifiedServiceDigest === null
        || row.credConnectedAccountId === null
        || row.credQualifiedIdentityDigest === null
        || row.rec_providerId === null
        || row.rec_accountSubjectId === null
        || row.rec_subjectKind === null
        || row.rec_quotaScope === null
    ) {
        return null;
    }
    // SQLite can retain unreadable JSON text in this column. With no
    // credential metadata we cannot prove this source owns the record.
    let credentialMetadata: unknown = row.credMetadata;
    if (typeof credentialMetadata === "string") {
        try {
            credentialMetadata = JSON.parse(credentialMetadata);
        } catch (error) {
            if (error instanceof SyntaxError) return null;
            throw error;
        }
    }
    return {
        accountId: row.sourceAccountId,
        servicePluginId: row.sourceServicePluginId,
        serviceLocalId: row.sourceServiceLocalId,
        qualifiedServiceDigest: row.sourceQualifiedServiceDigest,
        connectedAccountId: row.sourceConnectedAccountId,
        qualifiedIdentityDigest: row.sourceQualifiedIdentityDigest,
        credentialId: row.sourceCredentialId,
        bindingKind: row.sourceBindingKind,
        groupId: row.sourceGroupId,
        groupGeneration: row.sourceGroupGeneration === null ? null : Number(row.sourceGroupGeneration),
        credential: {
            id: row.credId,
            accountId: row.credAccountId,
            servicePluginId: row.credServicePluginId,
            serviceLocalId: row.credServiceLocalId,
            qualifiedServiceDigest: row.credQualifiedServiceDigest,
            connectedAccountId: row.credConnectedAccountId,
            qualifiedIdentityDigest: row.credQualifiedIdentityDigest,
            metadata: credentialMetadata,
        },
        providerAccountUsageRecord: {
            providerId: row.rec_providerId,
            accountSubjectId: row.rec_accountSubjectId,
            subjectKind: row.rec_subjectKind,
            quotaScope: row.rec_quotaScope,
            quotaScopeId: row.rec_quotaScopeId,
        },
    };
}
