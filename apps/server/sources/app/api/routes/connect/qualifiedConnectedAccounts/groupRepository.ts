import type { ConnectedAccountDirectExportContractV1, ConnectedAccountDirectExportProjectionV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { ConnectedServiceAuthGroupMemberStateV1Schema, ConnectedServiceAuthGroupPolicyV2Schema, parseConnectedServiceAuthGroupPolicy, type ConnectedServiceQuotaLimitSelectionV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { readQuotaRefusal, type QuotaRefusal } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import { QualifiedConnectedAccountGroupCreateV4Schema, QualifiedConnectedAccountGroupMemberAddV4Schema, QualifiedConnectedAccountGroupMemberDeleteV4Schema, QualifiedConnectedAccountGroupMemberMutationV4Schema, QualifiedConnectedAccountGroupPatchV4Schema, QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema, QualifiedConnectedAccountGroupActiveAccountV4Schema, QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountGroupStateV4Schema, qualifiedConnectedAccountGroupMemberSelectorKeyV4, type QualifiedConnectedAccountGroupMemberSelectorV4, QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountServiceRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { clearConnectedServiceAuthGroupMemberRuntimeBlockers, readConnectedServiceManualActiveProfileRuntimeBlocker } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { type QualifiedConnectedAccountGroupV4, type QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { Prisma } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";

import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { acquireAccountCredentialSourceTeamAdmissionInTx } from "@/app/teams/teamChanges";
import { resolveTeamCredentialEntitlementInTx } from "@/app/teams/credentials/resourceAccess";
import { readTeamCredentialPoolMemberService, readTeamCredentialSourceBinding } from "@/app/teams/credentials/sourceBindingRead";
import {
    isPrismaErrorCode,
} from "@/storage/prisma";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { recordConnectedServiceAccountProfileChange } from "../connectedServicesAccountProfileChange";
import {
    createQualifiedConnectedAccountGroupDigest,
    createQualifiedConnectedAccountIdentityDigest,
    createQualifiedConnectedAccountServiceDigest,
    parseStoredQualifiedConnectedAccountGroupRef,
    resolveLegacyServiceIdForQualifiedConnectedAccountService,
} from "./identity";
import {
    resolveQualifiedConnectedAccountStoredMetadata,
} from "./credentialStoredMetadataAdapter";

type QualifiedGroupRow = Readonly<{
    id: string;
    accountId: string;
    servicePluginId: string;
    serviceLocalId: string;
    qualifiedServiceDigest: string;
    qualifiedGroupDigest: string;
    groupId: string;
    displayName: string | null;
    policyJson: string;
    activeProfileId: string | null;
    activeConnectedAccountId: string | null;
    activeTeamCredentialMemberKey?: string | null;
    generation: number;
    runtimeStateRevision: number;
    stateJson: string | null;
    createdAt: Date;
    updatedAt: Date;
    members: ReadonlyArray<Readonly<{
        id?: string;
        credentialId?: string | null;
        teamCredentialResourceId?: string | null;
        teamCredentialResource?: Readonly<{ teamId: string }> | null;
        profileId?: string | null;
        accountId: string;
        qualifiedServiceDigest: string;
        qualifiedGroupDigest: string;
        qualifiedIdentityDigest: string | null;
        priority: number;
        enabled: boolean;
        stateJson: string | null;
        createdAt: Date;
        updatedAt: Date;
        credential: Readonly<{
            id?: string;
            accountId: string;
            servicePluginId: string;
            serviceLocalId: string;
            qualifiedServiceDigest: string;
            connectedAccountId: string;
            qualifiedIdentityDigest: string;
            metadata?: unknown;
            configurationRevision?: string | null;
            authenticationModeId?: string;
        }> | null;
    }>>;
}>;

type GroupMemberSelector = QualifiedConnectedAccountGroupMemberSelectorV4;
type TeamCredentialPoolSource = Readonly<{ teamId: string; resourceId: string }>;

function matchesGroupMember(member: QualifiedGroupRow["members"][number], source: GroupMemberSelector): boolean {
    return "memberKey" in source
        ? member.id === source.memberKey && member.teamCredentialResourceId != null
        : member.credential?.connectedAccountId === source.connectedAccountId;
}

function readGroupActiveSelection(row: Pick<
    QualifiedGroupRow, "activeConnectedAccountId" | "activeTeamCredentialMemberKey" | "members"
>): GroupMemberSelector | null {
    if (row.activeTeamCredentialMemberKey != null) {
        const source = { memberKey: row.activeTeamCredentialMemberKey };
        const member = row.members.find(candidate => matchesGroupMember(candidate, source));
        // Ending a Team's share cascades the borrowed member. The pool then goes on with the first
        // enabled member in its order, as when its owner removes the member in use.
        if (!member) {
            const next = row.members.find(candidate => candidate.enabled);
            return !next ? null : next.credential ? { connectedAccountId: next.credential.connectedAccountId }
                : next.id ? { memberKey: next.id } : null;
        }
        if (!member.enabled || row.activeConnectedAccountId !== null) {
            throw new Error("Qualified Connected Account group active shared member is inconsistent");
        }
        return source;
    }
    return row.activeConnectedAccountId === null ? null : { connectedAccountId: row.activeConnectedAccountId };
}

function readGroupMemberSelection(member: QualifiedGroupStoredRow["members"][number]): GroupMemberSelector {
    return member.credential ? { connectedAccountId: member.credential.connectedAccountId } : { memberKey: member.id };
}

type GroupActiveSince = NonNullable<ReturnType<typeof QualifiedConnectedAccountGroupStateV4Schema.parse>["activeSince"]>;

function activeSinceMatchesSelection(since: GroupActiveSince, selection: GroupMemberSelector): boolean {
    return "memberKey" in since
        ? "memberKey" in selection && since.memberKey === selection.memberKey
        : "connectedAccountId" in selection && since.accountId === selection.connectedAccountId;
}

function parseStoredJson<T>(
    schema: Readonly<{ parse(value: unknown): T }>,
    raw: string | null,
): T {
    return schema.parse(raw === null ? {} : JSON.parse(raw));
}

export function toQualifiedConnectedAccountGroup(
    row: QualifiedGroupRow,
): QualifiedConnectedAccountGroupV4 {
    const groupRef =
        parseStoredQualifiedConnectedAccountGroupRef(row);
    const service = groupRef.service;
    const serviceDigest =
        createQualifiedConnectedAccountServiceDigest(service);
    const groupDigest =
        createQualifiedConnectedAccountGroupDigest(groupRef);
    const members = row.members.map((member) => {
        if (member.accountId !== row.accountId || member.qualifiedServiceDigest !== serviceDigest) {
            throw new Error("Qualified Connected Account group member service mismatch");
        }
        if (member.qualifiedGroupDigest !== groupDigest) {
            throw new Error("Qualified Connected Account group member identity mismatch");
        }
        const details = {
            v: 1 as const,
            priority: member.priority,
            enabled: member.enabled,
            state: parseStoredJson(ConnectedServiceAuthGroupMemberStateV1Schema, member.stateJson),
            createdAt: member.createdAt.getTime(),
            updatedAt: member.updatedAt.getTime(),
        };
        const credential = member.credential;
        if (member.teamCredentialResourceId != null) {
            if (credential || member.qualifiedIdentityDigest !== null || !member.id || !member.teamCredentialResource) {
                throw new Error("Qualified Connected Account group shared member identity mismatch");
            }
            return {
                ...details,
                memberKey: member.id,
                teamCredential: { teamId: member.teamCredentialResource.teamId, resourceId: member.teamCredentialResourceId },
            };
        }
        if (
            !credential
            || credential.accountId !== row.accountId
            || credential.qualifiedServiceDigest !== serviceDigest
            || credential.servicePluginId !== service.pluginId
            || credential.serviceLocalId !== service.localId
        ) {
            throw new Error(
                "Qualified Connected Account group member service mismatch",
            );
        }
        if (
            member.qualifiedIdentityDigest !== credential.qualifiedIdentityDigest
        ) {
            throw new Error(
                "Qualified Connected Account group member identity mismatch",
            );
        }
        const accountRef = {
            service,
            accountId: credential.connectedAccountId,
        };
        if (
            credential.qualifiedIdentityDigest
            !== createQualifiedConnectedAccountIdentityDigest(accountRef)
        ) {
            throw new Error(
                "Qualified Connected Account group member credential mismatch",
            );
        }
        return { ...details, connectedAccountId: credential.connectedAccountId };
    });
    const active = readGroupActiveSelection(row);
    if (active && "connectedAccountId" in active
        && !members.some(member => "connectedAccountId" in member && member.connectedAccountId === active.connectedAccountId && member.enabled)) {
        throw new Error("Qualified Connected Account group active account is not an enabled member");
    }
    const state = parseStoredJson(QualifiedConnectedAccountGroupStateV4Schema, row.stateJson);
    const activeSince = state.activeSince && active && activeSinceMatchesSelection(state.activeSince, active)
        ? state.activeSince : null;
    return QualifiedConnectedAccountGroupV4Schema.parse({
        v: 1,
        ref: groupRef,
        incarnation: row.id,
        displayName: row.displayName,
        policy: parseConnectedServiceAuthGroupPolicy(JSON.parse(row.policyJson)),
        activeConnectedAccountId: active && "connectedAccountId" in active ? active.connectedAccountId : null,
        ...(active && "memberKey" in active ? { activeTeamCredentialMemberKey: active.memberKey } : {}),
        generation: row.generation,
        runtimeStateRevision: row.runtimeStateRevision,
        state: {
            ...state,
            activeSince,
            lastSwitchAt: activeSince?.atMs,
        },
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
        members,
    });
}

type QualifiedGroupListStorage = Pick<
    Tx,
    "connectedServiceAuthGroup" | "connectedServiceAuthGroupMember" | "serviceAccountToken"
>;

/**
 * An Account's groups are unbounded, and an include binds every column of the member and
 * credential foreign keys per row in one query (SQLite allows 999). Read both by row id instead.
 */
async function attachQualifiedGroupMembers<Group extends Readonly<{ id: string }>, Credential extends Readonly<{ id: string }>>(
    tx: QualifiedGroupListStorage,
    groups: readonly Group[],
    readCredentials: (ids: string[]) => Promise<Credential[]>,
) {
    const members = [];
    for (const chunk of portableQueryChunks({ values: groups.map((group) => group.id), bindingsPerValue: 1, fixedBindings: 2 })) {
        members.push(...await tx.connectedServiceAuthGroupMember.findMany({
            where: { groupDbId: { in: [...chunk] } },
            orderBy: [
                { priority: "asc" },
                { createdAt: "asc" },
                { id: "asc" },
            ],
            include: { teamCredentialResource: { select: { teamId: true } } },
        }));
    }
    const credentialIds = [...new Set(members.flatMap((member) => member.credentialId ?? []))];
    const credentialById = new Map<string, Credential>();
    for (const chunk of portableQueryChunks({ values: credentialIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        for (const credential of await readCredentials([...chunk])) credentialById.set(credential.id, credential);
    }
    type Member = (typeof members)[number] & Readonly<{ credential: Credential | null }>;
    const membersByGroupDbId = new Map<string, Member[]>();
    for (const member of members) {
        const attached = { ...member, credential: member.credentialId === null ? null : credentialById.get(member.credentialId) ?? null };
        const siblings = membersByGroupDbId.get(member.groupDbId);
        if (siblings) siblings.push(attached);
        else membersByGroupDbId.set(member.groupDbId, [attached]);
    }
    return groups.map((group) => ({ ...group, members: membersByGroupDbId.get(group.id) ?? [] }));
}

async function listQualifiedConnectedAccountGroupsByFilter(
    tx: QualifiedGroupListStorage,
    params: Readonly<{
        accountId: string;
        service?: QualifiedConnectedAccountServiceRef;
    }>,
): Promise<QualifiedConnectedAccountGroupV4[]> {
    const service = params.service
        ? QualifiedConnectedAccountServiceRefSchema.parse(params.service)
        : null;
    const serviceDigest = service
        ? createQualifiedConnectedAccountServiceDigest(service)
        : null;
    const rows = await tx.connectedServiceAuthGroup.findMany({
        where: {
            accountId: params.accountId,
            ...(serviceDigest
                ? { qualifiedServiceDigest: serviceDigest }
                : {}),
        },
        orderBy: [
            { servicePluginId: "asc" },
            { serviceLocalId: "asc" },
            { groupId: "asc" },
            { id: "asc" },
        ],
    });
    const preparedRows = rows.filter((row) => {
        const canonicalValues = [
            row.servicePluginId,
            row.serviceLocalId,
            row.qualifiedServiceDigest,
            row.qualifiedGroupDigest,
        ];
        const presentCount = canonicalValues.filter(
            (value) => typeof value === "string" && value.length > 0,
        ).length;
        if (presentCount === 0 && service === null) return false;
        if (presentCount !== canonicalValues.length) {
            throw new Error(
                "Qualified Connected Account group identity is incomplete",
            );
        }
        return true;
    });
    const withMembers = await attachQualifiedGroupMembers(tx, preparedRows, async (ids) => await tx.serviceAccountToken.findMany({
        where: { id: { in: ids } },
        select: {
            id: true,
            accountId: true,
            servicePluginId: true,
            serviceLocalId: true,
            qualifiedServiceDigest: true,
            connectedAccountId: true,
            qualifiedIdentityDigest: true,
        },
    }));
    return withMembers.map(toQualifiedConnectedAccountGroup);
}

export async function listAllQualifiedConnectedAccountGroupsInTx(
    tx: QualifiedGroupListStorage,
    params: Readonly<{ accountId: string }>,
): Promise<QualifiedConnectedAccountGroupV4[]> {
    return await listQualifiedConnectedAccountGroupsByFilter(tx, params);
}

export async function listQualifiedConnectedAccountGroups(
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
    }>,
): Promise<QualifiedConnectedAccountGroupV4[]> {
    return await listQualifiedConnectedAccountGroupsByFilter(db, params);
}

const QUALIFIED_GROUP_MEMBER_CREDENTIAL_SELECT = {
    id: true,
    profileId: true,
    servicePluginId: true,
    serviceLocalId: true,
    qualifiedServiceDigest: true,
    connectedAccountId: true,
    qualifiedIdentityDigest: true,
    metadata: true,
} as const satisfies Prisma.ServiceAccountTokenSelect;

const qualifiedGroupCredentialSelect = {
    accountId: true,
    servicePluginId: true,
    serviceLocalId: true,
    qualifiedServiceDigest: true,
    connectedAccountId: true,
    qualifiedIdentityDigest: true,
    profileId: true,
    id: true,
    metadata: true,
    configurationRevision: true,
    authenticationModeId: true,
} as const satisfies Prisma.ServiceAccountTokenSelect;

const qualifiedGroupInclude = {
    members: {
        orderBy: [
            { priority: "asc" as const },
            { createdAt: "asc" as const },
            { id: "asc" as const },
        ],
        include: {
            teamCredentialResource: { select: { teamId: true } },
            credential: { select: qualifiedGroupCredentialSelect },
        },
    },
} satisfies Prisma.ConnectedServiceAuthGroupInclude;

async function readQualifiedGroupRowInTx(
    tx: QualifiedGroupListStorage,
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        groupId: string;
    }>,
) {
    const service =
        QualifiedConnectedAccountServiceRefSchema.parse(params.service);
    const groupRef = QualifiedConnectedAccountGroupRefSchema.parse({
        service,
        groupId: params.groupId,
    });
    const qualifiedGroupDigest =
        createQualifiedConnectedAccountGroupDigest(groupRef);
    const row = await tx.connectedServiceAuthGroup.findUnique({
        where: {
            accountId_qualifiedGroupDigest: {
                accountId: params.accountId,
                qualifiedGroupDigest,
            },
        },
        include: qualifiedGroupInclude,
    });
    if (!row) return null;
    const storedRef =
        parseStoredQualifiedConnectedAccountGroupRef(row);
    if (
        storedRef.service.pluginId !== service.pluginId
        || storedRef.service.localId !== service.localId
        || storedRef.groupId !== params.groupId
    ) {
        throw new Error(
            "Qualified Connected Account group identity digest collision",
        );
    }
    return row;
}

type QualifiedGroupStoredRow = NonNullable<
    Awaited<ReturnType<typeof readQualifiedGroupRowInTx>>
>;

export type QualifiedConnectedAccountGroupSourceSnapshot = Readonly<{
    incarnation: string;
    generation: number;
    runtimeStateRevision: number;
    activeConnectedAccountId: string | null;
    activeTeamCredentialMemberKey?: string;
    quotaLimitSelection?: ConnectedServiceQuotaLimitSelectionV1;
    members: readonly QualifiedConnectedAccountGroupSourceMember[];
}>;

type QualifiedConnectedAccountGroupSourceMember = Readonly<{
    priority: number;
    enabled: boolean;
} & (
    { memberKey: string; teamCredential: TeamCredentialPoolSource }
    | {
        account: Readonly<{ service: QualifiedConnectedAccountServiceRef; accountId: string }>;
        credentialIncarnation: string;
        credentialRevision: string | null;
        configurationRevision: string | null;
        authenticationModeId: string;
        status: ReturnType<typeof resolveQualifiedConnectedAccountStoredMetadata>["status"];
        directExportContract: ConnectedAccountDirectExportContractV1 | null;
        directExportFailure?: ConnectedAccountDirectExportProjectionV1['directExportFailure'];
        contributionContractVersion: string | null;
        /** The vendor's present refusal of this account. */
        quotaRefusal?: QuotaRefusal | null;
    }
)>;

function projectQualifiedConnectedAccountGroupSourceSnapshot(
    current: QualifiedGroupStoredRow,
): QualifiedConnectedAccountGroupSourceSnapshot {
    const projected = toQualifiedConnectedAccountGroup(current);
    return Object.freeze({
        incarnation: current.id,
        generation: projected.generation,
        runtimeStateRevision: projected.runtimeStateRevision,
        activeConnectedAccountId: projected.activeConnectedAccountId,
        ...(projected.activeTeamCredentialMemberKey !== undefined
            ? { activeTeamCredentialMemberKey: projected.activeTeamCredentialMemberKey }
            : {}),
        ...(projected.policy.quotaLimitSelection ? { quotaLimitSelection: projected.policy.quotaLimitSelection } : {}),
        members: Object.freeze(projected.members.map((member, index) => {
            const { priority, enabled } = member;
            if ("teamCredential" in member) {
                return Object.freeze({ teamCredential: Object.freeze(member.teamCredential), memberKey: member.memberKey, priority, enabled });
            }
            // Projection preserves row order and already validated its membership identity.
            const credential = current.members[index]!.credential!;
            const sourceMetadata = resolveQualifiedConnectedAccountStoredMetadata({ rowId: credential.id, metadata: credential.metadata });
            return Object.freeze({
                account: Object.freeze({ service: Object.freeze({ ...projected.ref.service }), accountId: member.connectedAccountId }),
                credentialIncarnation: credential.id,
                credentialRevision: sourceMetadata.credentialRevision,
                configurationRevision: credential.configurationRevision ?? null,
                authenticationModeId: credential.authenticationModeId,
                status: sourceMetadata.status,
                directExportContract: sourceMetadata.directExportContract,
                ...(sourceMetadata.directExportFailure ? { directExportFailure: sourceMetadata.directExportFailure } : {}),
                contributionContractVersion: sourceMetadata.contributionContractVersion,
                quotaRefusal: readQuotaRefusal(member.state),
                priority,
                enabled,
            });
        })),
    });
}

/**
 * Reads every exact Pool source requested by one administration page in a
 * single persistence query. Results stay aligned with callers so repeated
 * resources do not create repeated source-owner reads.
 */
export async function readQualifiedConnectedAccountGroupSourceSnapshotsInTx(
    tx: Tx,
    params: readonly Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        groupId: string;
    }>[],
): Promise<readonly (QualifiedConnectedAccountGroupSourceSnapshot | null)[]> {
    if (params.length === 0) return [];
    const prepared = params.map((input) => {
        const service = QualifiedConnectedAccountServiceRefSchema.parse(
            input.service,
        );
        const groupRef = QualifiedConnectedAccountGroupRefSchema.parse({
            service,
            groupId: input.groupId,
        });
        return {
            accountId: input.accountId,
            groupRef,
            qualifiedGroupDigest:
                createQualifiedConnectedAccountGroupDigest(groupRef),
        };
    });
    const unique = [...new Map(prepared.map((input) => [
        `${input.accountId}\u0000${input.qualifiedGroupDigest}`,
        input,
    ])).values()];
    const digestsByAccount = new Map<string, string[]>();
    for (const input of unique) {
        const list = digestsByAccount.get(input.accountId);
        if (list) list.push(input.qualifiedGroupDigest);
        else digestsByAccount.set(input.accountId, [input.qualifiedGroupDigest]);
    }
    const rowByKey = new Map<string, QualifiedGroupStoredRow>();
    const attachStoredMembers = <Group extends Readonly<{ id: string }>>(groups: readonly Group[]) => attachQualifiedGroupMembers(
        tx, groups, async (ids) => await tx.serviceAccountToken.findMany({ where: { id: { in: ids } }, select: qualifiedGroupCredentialSelect }));
    if (digestsByAccount.size > 1) {
        for (const chunk of portableQueryChunks({ values: unique, bindingsPerValue: 2, fixedBindings: 2 })) {
            const rows = await attachStoredMembers(await tx.connectedServiceAuthGroup.findMany({
                where: {
                    OR: chunk.map((item) => ({
                        accountId: item.accountId,
                        qualifiedGroupDigest: item.qualifiedGroupDigest,
                    })),
                },
            }));
            for (const row of rows) {
                rowByKey.set(`${row.accountId}\u0000${row.qualifiedGroupDigest}`, row);
            }
        }
    } else {
        for (const [accountId, digests] of digestsByAccount) {
            for (const chunk of portableQueryChunks({ values: digests, bindingsPerValue: 1, fixedBindings: 2 })) {
                const rows = await attachStoredMembers(await tx.connectedServiceAuthGroup.findMany({
                    where: {
                        accountId,
                        qualifiedGroupDigest: { in: [...chunk] },
                    },
                }));
                for (const row of rows) {
                    rowByKey.set(`${row.accountId}\u0000${row.qualifiedGroupDigest}`, row);
                }
            }
        }
    }
    return prepared.map((input) => {
        const current = rowByKey.get(
            `${input.accountId}\u0000${input.qualifiedGroupDigest}`,
        );
        if (!current) return null;
        const storedRef = parseStoredQualifiedConnectedAccountGroupRef(current);
        if (
            storedRef.service.pluginId !== input.groupRef.service.pluginId
            || storedRef.service.localId !== input.groupRef.service.localId
            || storedRef.groupId !== input.groupRef.groupId
        ) {
            throw new Error(
                "Qualified Connected Account group identity digest collision",
            );
        }
        return projectQualifiedConnectedAccountGroupSourceSnapshot(current);
    });
}

/**
 * Reads the Pool's current source-owned membership without authorizing a
 * caller or selecting an active Account. Team credential code uses this
 * internal projection only to verify a pinned Pool lifetime and enumerate
 * explicitly disclosed direct members. Generation, policy and switching stay
 * owned by the ordinary Connected Account runtime.
 */
export async function readQualifiedConnectedAccountGroupSourceSnapshotInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        groupId: string;
    }>,
): Promise<QualifiedConnectedAccountGroupSourceSnapshot | null> {
    const current = await readQualifiedGroupRowInTx(tx, params);
    if (!current) return null;
    return projectQualifiedConnectedAccountGroupSourceSnapshot(current);
}

/** Reads the existing Pool lifetime without projecting its private members. */
export async function readQualifiedConnectedAccountGroupSourceIdentityInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        groupId: string;
    }>,
): Promise<Readonly<{ incarnation: string }> | null> {
    const current = await readQualifiedConnectedAccountGroupSourceSnapshotInTx(
        tx,
        params,
    );
    return current ? { incarnation: current.incarnation } : null;
}

export async function readQualifiedConnectedAccountGroup(
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        groupId: string;
    }>,
): Promise<QualifiedConnectedAccountGroupV4 | null> {
    const row = await readQualifiedGroupRowInTx(db, params);
    return row ? toQualifiedConnectedAccountGroup(row) : null;
}

export type QualifiedConnectedAccountGroupMutationResult =
    | Readonly<{
        status: "written";
        group: QualifiedConnectedAccountGroupV4;
    }>
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "deleted" }>
    | Readonly<{ status: "already_exists" }>
    | Readonly<{
        status: "superseded";
        runtimeStateRevision: number | null;
    }>
    | Readonly<{
        status: "generation_superseded";
        generation: number;
    }>
    | Readonly<{ status: "incarnation_superseded" }>
    | Readonly<{ status: "source_superseded" }>
    | Readonly<{ status: "member_not_found" }>
    | Readonly<{ status: "member_disabled" }>
    | Readonly<{
        status: "runtime_cooldown";
        resetAtMs?: number;
    }>;

class QualifiedGroupMemberCasConflictError extends Error {
    constructor() {
        super("Qualified Connected Account group member CAS lost");
        this.name = "QualifiedGroupMemberCasConflictError";
    }
}

type QualifiedGroupMutationAdmissionStorage = QualifiedGroupListStorage;

type QualifiedGroupMutationAdmissionResult =
    | Readonly<{ status: "current"; current: QualifiedGroupStoredRow }>
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "incarnation_superseded" }>;

/** Owns exact-incarnation mutation admission for the canonical V4 group. */
async function readQualifiedGroupMutationAdmissionInTx(
    tx: QualifiedGroupMutationAdmissionStorage,
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        groupId: string;
        expectedIncarnation?: string | null;
    }>,
): Promise<QualifiedGroupMutationAdmissionResult> {
    const current = await readQualifiedGroupRowInTx(tx, params);
    if (!current) return { status: "not_found" };
    if (
        params.expectedIncarnation !== undefined
        && params.expectedIncarnation !== current.id
    ) {
        return { status: "incarnation_superseded" };
    }
    return { status: "current", current };
}

async function settleQualifiedGroupMemberCasConflict(
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        groupId: string;
        expectedGeneration: number;
        expectedIncarnation?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    const admission = await readQualifiedGroupMutationAdmissionInTx(db, params);
    if (admission.status !== "current") return admission;
    const latest = admission.current;
    if (latest.generation === params.expectedGeneration) {
        return {
            status: "superseded",
            runtimeStateRevision: latest.runtimeStateRevision,
        };
    }
    return {
        status: "generation_superseded",
        generation: latest.generation,
    };
}

function encodeStoredState(
    schema: Readonly<{ parse(value: unknown): unknown }>,
    value: unknown,
): string {
    return JSON.stringify(schema.parse(value));
}

/** The group row owns active-member identity, switch provenance and its clock in one write. */
function encodeQualifiedGroupStateForSelection(input: Readonly<{
    currentStateJson: string | null;
    nextState?: unknown;
    previous: GroupMemberSelector | null;
    next: GroupMemberSelector | null;
    nowMs?: number;
    switchReason?: string;
}>): string {
    const previousState = parseStoredJson(QualifiedConnectedAccountGroupStateV4Schema, input.currentStateJson);
    const nextState = QualifiedConnectedAccountGroupStateV4Schema.parse(input.nextState ?? previousState);
    const { previous, next } = input;
    const changed = previous === null || next === null ? previous !== next
        : qualifiedConnectedAccountGroupMemberSelectorKeyV4(previous) !== qualifiedConnectedAccountGroupMemberSelectorKeyV4(next);
    let activeSince: GroupActiveSince | undefined;
    if (next !== null) {
        if (changed) {
            const atMs = input.nowMs ?? Date.now();
            activeSince = "memberKey" in next ? { memberKey: next.memberKey, atMs }
                : { accountId: next.connectedAccountId, atMs };
        } else if (previousState.activeSince && activeSinceMatchesSelection(previousState.activeSince, next)) {
            activeSince = previousState.activeSince;
        }
    }
    return encodeStoredState(QualifiedConnectedAccountGroupStateV4Schema, {
        ...nextState,
        lastSwitchReason: input.switchReason ?? (changed ? "manual" : previousState.lastSwitchReason ?? nextState.lastSwitchReason),
        activeSince,
        lastSwitchAt: activeSince?.atMs,
    });
}

export function encodeQualifiedGroupStateForActiveAccount(input: Readonly<{
    currentStateJson: string | null;
    nextState?: unknown;
    previousActiveAccountId: string | null;
    nextActiveAccountId: string | null;
    nowMs?: number;
    switchReason?: string;
}>): string {
    return encodeQualifiedGroupStateForSelection({
        ...input,
        previous: input.previousActiveAccountId === null ? null : { connectedAccountId: input.previousActiveAccountId },
        next: input.nextActiveAccountId === null ? null : { connectedAccountId: input.nextActiveAccountId },
    });
}

export function encodeQualifiedGroupActiveMemberData(input: Readonly<{
    currentStateJson: string | null;
    previous: GroupMemberSelector | null;
    next: GroupMemberSelector | null;
    legacyProfileId?: string | null;
    switchReason?: string;
}>) {
    return {
        activeConnectedAccountId: input.next && "connectedAccountId" in input.next ? input.next.connectedAccountId : null,
        activeTeamCredentialMemberKey: input.next && "memberKey" in input.next ? input.next.memberKey : null,
        activeProfileId: input.legacyProfileId ?? null,
        stateJson: encodeQualifiedGroupStateForSelection(input),
    };
}

async function finishQualifiedGroupMutation(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        groupId: string;
        recordProfileChange?: boolean;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    const row = await readQualifiedGroupRowInTx(tx, params);
    if (!row) return { status: "not_found" };
    if (params.recordProfileChange !== false) {
        await recordConnectedServiceAccountProfileChange({
            tx,
            accountId: params.accountId,
            service: params.service,
            reason: 'group',
        });
    }
    return {
        status: "written",
        group: toQualifiedConnectedAccountGroup(row),
    };
}

export async function createQualifiedConnectedAccountGroup(
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        group: {
            groupId: string;
            displayName?: string | null;
            state?: unknown;
            policy?: unknown;
        };
        initialMembers?: ReadonlyArray<Readonly<{
            connectedAccountId: string;
            priority?: number;
            enabled?: boolean;
            state?: unknown;
        }>>;
        activeConnectedAccountId?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    const parsed = QualifiedConnectedAccountGroupCreateV4Schema.parse({
        service: params.service,
        group: params.group,
    });
    return await inTx(async (tx) => {
        await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'content' });
        const serviceDigest =
            createQualifiedConnectedAccountServiceDigest(parsed.service);
        const groupDigest =
            createQualifiedConnectedAccountGroupDigest({
                service: parsed.service,
                groupId: parsed.group.groupId,
            });
        const existing = await readQualifiedGroupRowInTx(tx, {
            accountId: params.accountId,
            service: parsed.service,
            groupId: parsed.group.groupId,
        });
        if (existing) return { status: "already_exists" };
        const legacyServiceId =
            resolveLegacyServiceIdForQualifiedConnectedAccountService(
                parsed.service,
            );
        const initialMembers = params.initialMembers ?? [];
        const memberIds = initialMembers.map(
            (member) => member.connectedAccountId,
        );
        if (new Set(memberIds).size !== memberIds.length) {
            return { status: "already_exists" };
        }
        type QualifiedGroupMemberCredentialRow = Prisma.ServiceAccountTokenGetPayload<{
            select: typeof QUALIFIED_GROUP_MEMBER_CREDENTIAL_SELECT;
        }>;
        const credentials = new Map<string, QualifiedGroupMemberCredentialRow>();
        const digestsByMemberId = new Map(initialMembers.map((member) => [
            member.connectedAccountId,
            createQualifiedConnectedAccountIdentityDigest({
                service: parsed.service,
                accountId: member.connectedAccountId,
            }),
        ]));
        const credentialByDigest = new Map<string, QualifiedGroupMemberCredentialRow>();
        if (initialMembers.length > 0) {
            for (const chunk of portableQueryChunks({
                values: [...new Set(digestsByMemberId.values())],
                bindingsPerValue: 1,
                fixedBindings: 2,
            })) {
                const fetchedCredentials = await tx.serviceAccountToken.findMany({
                    where: {
                        accountId: params.accountId,
                        qualifiedIdentityDigest: { in: [...chunk] },
                    },
                    select: QUALIFIED_GROUP_MEMBER_CREDENTIAL_SELECT,
                });
                for (const row of fetchedCredentials) {
                    credentialByDigest.set(row.qualifiedIdentityDigest, row);
                }
            }
        }
        for (const member of initialMembers) {
            const qualifiedIdentityDigest = digestsByMemberId.get(member.connectedAccountId)!;
            const credential = credentialByDigest.get(qualifiedIdentityDigest) ?? null;
            if (
                !credential
                || credential.servicePluginId !== parsed.service.pluginId
                || credential.serviceLocalId !== parsed.service.localId
                || credential.qualifiedServiceDigest !== serviceDigest
                || credential.connectedAccountId
                    !== member.connectedAccountId
                || credential.qualifiedIdentityDigest
                    !== qualifiedIdentityDigest
            ) {
                return { status: "member_not_found" };
            }
            if (
                resolveQualifiedConnectedAccountStoredMetadata({
                    rowId: credential.id,
                    metadata: credential.metadata,
                }).revisionSemantics === "legacy_unfenced"
            ) {
                return { status: "source_superseded" };
            }
            credentials.set(member.connectedAccountId, credential);
        }
        if (params.activeConnectedAccountId !== undefined
            && params.activeConnectedAccountId !== null) {
            const activeMember = initialMembers.find((member) =>
                member.connectedAccountId
                    === params.activeConnectedAccountId);
            if (!activeMember || activeMember.enabled === false) {
                return { status: "member_disabled" };
            }
        }
        const created = await tx.connectedServiceAuthGroup.create({
            data: {
                accountId: params.accountId,
                vendor: legacyServiceId,
                servicePluginId: parsed.service.pluginId,
                serviceLocalId: parsed.service.localId,
                qualifiedServiceDigest: serviceDigest,
                qualifiedGroupDigest: groupDigest,
                groupId: parsed.group.groupId,
                displayName: parsed.group.displayName ?? null,
                policyJson: encodeStoredState(
                    ConnectedServiceAuthGroupPolicyV2Schema,
                    parsed.group.policy,
                ),
                stateJson: encodeQualifiedGroupStateForActiveAccount({
                    currentStateJson: null,
                    nextState: parsed.group.state ?? {},
                    previousActiveAccountId: null,
                    nextActiveAccountId: params.activeConnectedAccountId ?? null,
                }),
                activeConnectedAccountId:
                    params.activeConnectedAccountId ?? null,
                activeProfileId: legacyServiceId === null
                    ? null
                    : params.activeConnectedAccountId ?? null,
            },
            select: { id: true },
        }).catch((error: unknown) => {
            if (isPrismaErrorCode(error, "P2002")) return null;
            throw error;
        });
        if (created === null) return { status: "already_exists" };
        if (initialMembers.length > 0) {
            await tx.connectedServiceAuthGroupMember.createMany({
                data: initialMembers.map((member) => {
                    const credential =
                        credentials.get(member.connectedAccountId);
                    if (!credential) {
                        throw new Error(
                            "Qualified Connected Account group credential disappeared",
                        );
                    }
                    return {
                        groupDbId: created.id,
                        accountId: params.accountId,
                        credentialId: credential.id,
                        qualifiedServiceDigest: serviceDigest,
                        qualifiedGroupDigest: groupDigest,
                        qualifiedIdentityDigest:
                            credential.qualifiedIdentityDigest,
                        vendor: legacyServiceId,
                        groupId: legacyServiceId === null
                            ? null
                            : parsed.group.groupId,
                        profileId: legacyServiceId === null
                            ? null
                            : credential.profileId,
                        priority: member.priority ?? 100,
                        enabled: member.enabled ?? true,
                        stateJson: encodeStoredState(
                            ConnectedServiceAuthGroupMemberStateV1Schema,
                            member.state ?? {},
                        ),
                    };
                }),
            });
        }
        return await finishQualifiedGroupMutation(tx, {
            accountId: params.accountId,
            service: parsed.service,
            groupId: parsed.group.groupId,
        });
    });
}

export async function patchQualifiedConnectedAccountGroup(
    params: Readonly<{
        accountId: string;
        patch: unknown;
        expectedIncarnation?: string | null;
        activeConnectedAccountId?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    const patch = QualifiedConnectedAccountGroupPatchV4Schema.parse(
        params.patch,
    );
    return await inTx(async (tx) => {
        await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'content' });
        const admission = await readQualifiedGroupMutationAdmissionInTx(tx, {
            accountId: params.accountId,
            service: patch.service,
            groupId: patch.groupId,
            expectedIncarnation: params.expectedIncarnation,
        });
        if (admission.status !== "current") return admission;
        const current = admission.current;
        if (
            patch.expectedGeneration !== current.generation
        ) {
            return {
                status: "generation_superseded",
                generation: current.generation,
            };
        }
        if (
            patch.expectedRuntimeStateRevision !== undefined
            && patch.expectedRuntimeStateRevision
                !== current.runtimeStateRevision
        ) {
            return {
                status: "superseded",
                runtimeStateRevision: current.runtimeStateRevision,
            };
        }
        let nextPolicyJson: string | null = null;
        if (patch.policy !== undefined) {
            // Merge with stored policy so fields hidden from readers by feature settings survive edits.
            const currentPolicy = parseConnectedServiceAuthGroupPolicy(JSON.parse(current.policyJson));
            nextPolicyJson = encodeStoredState(ConnectedServiceAuthGroupPolicyV2Schema, {
                ...currentPolicy,
                ...patch.policy,
                switchOn: { ...currentPolicy.switchOn, ...patch.policy.switchOn },
            });
        }
        const active = readGroupActiveSelection(current);
        const nextActive = params.activeConnectedAccountId === undefined ? active
            : params.activeConnectedAccountId === null ? null : { connectedAccountId: params.activeConnectedAccountId };
        const activeAccountChanged = params.activeConnectedAccountId !== undefined
            && (params.activeConnectedAccountId !== current.activeConnectedAccountId
                || current.activeTeamCredentialMemberKey !== null);
        const nextStateJson = patch.state === undefined && !activeAccountChanged ? null
            : encodeQualifiedGroupStateForSelection({
                currentStateJson: current.stateJson,
                nextState: patch.state,
                previous: active,
                next: nextActive,
            });
        const runtimeStateChanged = nextStateJson !== null && nextStateJson !== current.stateJson;
        if (
            params.activeConnectedAccountId !== undefined
            && params.activeConnectedAccountId !== null
        ) {
            const activeMember = current.members.find((member) =>
                member.credential?.connectedAccountId === params.activeConnectedAccountId);
            if (!activeMember) return { status: "member_not_found" };
            if (!activeMember.enabled) return { status: "member_disabled" };
            if (
                !activeMember.credential
                || resolveQualifiedConnectedAccountStoredMetadata({
                    rowId: activeMember.credential.id,
                    metadata: activeMember.credential.metadata,
                }).revisionSemantics === "legacy_unfenced"
            ) {
                return { status: "source_superseded" };
            }
            const runtimeBlocker =
                readConnectedServiceManualActiveProfileRuntimeBlocker(
                    parseStoredJson(
                        ConnectedServiceAuthGroupMemberStateV1Schema,
                        activeMember.stateJson,
                    ),
                    Date.now(),
                );
            if (
                runtimeBlocker !== null
                && patch.overrideRuntimeCooldown !== true
            ) {
                return {
                    status: "runtime_cooldown",
                    ...runtimeBlocker,
                };
            }
        }
        const structuralChanged =
            patch.displayName !== undefined || patch.policy !== undefined;
        const updated = await tx.connectedServiceAuthGroup.updateMany({
            where: {
                id: current.id,
                generation: current.generation,
                runtimeStateRevision: current.runtimeStateRevision,
            },
            data: {
                ...(patch.displayName !== undefined
                    ? { displayName: patch.displayName }
                    : {}),
                ...(nextPolicyJson !== null
                    ? {
                        policyJson: nextPolicyJson,
                    }
                    : {}),
                ...(nextStateJson !== null
                    ? {
                        stateJson: nextStateJson,
                    }
                    : {}),
                ...(activeAccountChanged
                    ? {
                        activeConnectedAccountId:
                            params.activeConnectedAccountId,
                        activeTeamCredentialMemberKey: null,
                        activeProfileId: current.vendor === null
                            ? null
                            : params.activeConnectedAccountId,
                    }
                    : {}),
                ...(structuralChanged
                    ? { generation: { increment: 1 } }
                    : {}),
                ...(runtimeStateChanged
                    ? { runtimeStateRevision: { increment: 1 } }
                    : {}),
            },
        });
        if (updated.count !== 1) {
            const latestAdmission =
                await readQualifiedGroupMutationAdmissionInTx(tx, {
                    accountId: params.accountId,
                    service: patch.service,
                    groupId: patch.groupId,
                    expectedIncarnation: params.expectedIncarnation,
                });
            if (latestAdmission.status === "incarnation_superseded") {
                return { status: "incarnation_superseded" };
            }
            const latest = latestAdmission.status === "current"
                ? latestAdmission.current
                : null;
            if (
                latest
                && latest.generation !== current.generation
            ) {
                return {
                    status: "generation_superseded",
                    generation: latest.generation,
                };
            }
            return {
                status: "superseded",
                runtimeStateRevision:
                    latest?.runtimeStateRevision ?? null,
            };
        }
        return await finishQualifiedGroupMutation(tx, {
            accountId: params.accountId,
            service: patch.service,
            groupId: patch.groupId,
        });
    });
}

export async function deleteQualifiedConnectedAccountGroup(
    params: Readonly<{
        accountId: string;
        service: QualifiedConnectedAccountServiceRef;
        groupId: string;
        expectedGeneration: number;
        expectedRuntimeStateRevision?: number;
        expectedIncarnation?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    const service =
        QualifiedConnectedAccountServiceRefSchema.parse(params.service);
    return await inTx(async (tx) => {
        await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'content' });
        const admission = await readQualifiedGroupMutationAdmissionInTx(tx, {
            accountId: params.accountId,
            service,
            groupId: params.groupId,
            expectedIncarnation: params.expectedIncarnation,
        });
        if (admission.status !== "current") return admission;
        const current = admission.current;
        if (params.expectedGeneration !== current.generation) {
            return {
                status: "generation_superseded",
                generation: current.generation,
            };
        }
        if (
            params.expectedRuntimeStateRevision !== undefined
            && params.expectedRuntimeStateRevision
                !== current.runtimeStateRevision
        ) {
            return {
                status: "superseded",
                runtimeStateRevision: current.runtimeStateRevision,
            };
        }
        const deleted = await tx.connectedServiceAuthGroup.deleteMany({
            where: {
                id: current.id,
                generation: current.generation,
                runtimeStateRevision: current.runtimeStateRevision,
            },
        });
        if (deleted.count !== 1) {
            const latestAdmission =
                await readQualifiedGroupMutationAdmissionInTx(tx, {
                    accountId: params.accountId,
                    service,
                    groupId: params.groupId,
                    expectedIncarnation: params.expectedIncarnation,
                });
            if (latestAdmission.status === "incarnation_superseded") {
                return { status: "incarnation_superseded" };
            }
            const latest = latestAdmission.status === "current"
                ? latestAdmission.current
                : null;
            if (
                latest
                && latest.generation !== current.generation
            ) {
                return {
                    status: "generation_superseded",
                    generation: latest.generation,
                };
            }
            return {
                status: "superseded",
                runtimeStateRevision:
                    latest?.runtimeStateRevision
                    ?? current.runtimeStateRevision,
            };
        }
        await tx.connectedServiceUsageSource.deleteMany({
            where: {
                accountId: params.accountId,
                qualifiedServiceDigest: current.qualifiedServiceDigest,
                bindingKind: "group_member",
                groupId: params.groupId,
            },
        });
        await recordConnectedServiceAccountProfileChange({
            tx,
            accountId: params.accountId,
            service: params.service,
            reason: 'group-delete',
        });
        return { status: "deleted" };
    });
}

export async function patchQualifiedConnectedAccountGroupRuntimeState(
    params: Readonly<{
        accountId: string;
        patch: unknown;
        expectedIncarnation?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    const patch =
        QualifiedConnectedAccountGroupRuntimeStatePatchV4Schema.parse(
            params.patch,
        );
    return await inTx(async (tx) => {
        await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'content' });
        const admission = await readQualifiedGroupMutationAdmissionInTx(tx, {
            accountId: params.accountId,
            service: patch.service,
            groupId: patch.groupId,
            expectedIncarnation: params.expectedIncarnation,
        });
        if (admission.status !== "current") return admission;
        const current = admission.current;
        if (
            patch.expectedGeneration !== current.generation
        ) {
            return {
                status: "generation_superseded",
                generation: current.generation,
            };
        }
        if (
            current.runtimeStateRevision
                !== patch.expectedRuntimeStateRevision
        ) {
            return {
                status: "superseded",
                runtimeStateRevision: current.runtimeStateRevision,
            };
        }
        const membersBySelection = new Map(current.members.map(member => [
            qualifiedConnectedAccountGroupMemberSelectorKeyV4(readGroupMemberSelection(member)), member,
        ]));
        if (patch.runtimeState.memberStates.some(member => !membersBySelection.has(qualifiedConnectedAccountGroupMemberSelectorKeyV4(member)))) {
            return { status: "member_not_found" };
        }
        const active = readGroupActiveSelection(current);
        const nextStateJson = patch.runtimeState.state === undefined ? current.stateJson
            : encodeQualifiedGroupStateForSelection({
                currentStateJson: current.stateJson,
                nextState: patch.runtimeState.state,
                previous: active,
                next: active,
            });
        const changedMembers: Array<Readonly<{ id: string; stateJson: string }>> = [];
        for (const member of patch.runtimeState.memberStates) {
            const stored = membersBySelection.get(qualifiedConnectedAccountGroupMemberSelectorKeyV4(member))!;
            if (!isDeepStrictEqual(
                member.state,
                parseStoredJson(ConnectedServiceAuthGroupMemberStateV1Schema, stored.stateJson),
            )) {
                changedMembers.push({
                    id: stored.id,
                    stateJson: encodeStoredState(ConnectedServiceAuthGroupMemberStateV1Schema, member.state),
                });
            }
        }
        if (isDeepStrictEqual(
            parseStoredJson(QualifiedConnectedAccountGroupStateV4Schema, nextStateJson),
            parseStoredJson(QualifiedConnectedAccountGroupStateV4Schema, current.stateJson),
        ) && changedMembers.length === 0) {
            return { status: "written", group: toQualifiedConnectedAccountGroup(current) };
        }
        const write = await tx.connectedServiceAuthGroup.updateMany({
            where: {
                id: current.id,
                generation: current.generation,
                runtimeStateRevision:
                    patch.expectedRuntimeStateRevision,
            },
            data: {
                ...(patch.runtimeState.state !== undefined
                    ? {
                        stateJson: nextStateJson,
                    }
                    : {}),
                runtimeStateRevision: { increment: 1 },
            },
        });
        if (write.count !== 1) {
            const latestAdmission =
                await readQualifiedGroupMutationAdmissionInTx(tx, {
                    accountId: params.accountId,
                    service: patch.service,
                    groupId: patch.groupId,
                    expectedIncarnation: params.expectedIncarnation,
                });
            if (latestAdmission.status === "incarnation_superseded") {
                return { status: "incarnation_superseded" };
            }
            const latest = latestAdmission.status === "current"
                ? latestAdmission.current
                : null;
            if (
                latest
                && latest.generation !== current.generation
            ) {
                return {
                    status: "generation_superseded",
                    generation: latest.generation,
                };
            }
            return {
                status: "superseded",
                runtimeStateRevision:
                    latest?.runtimeStateRevision
                    ?? current.runtimeStateRevision,
            };
        }
        if (changedMembers.length > 1 && typeof (tx as { $executeRaw?: unknown }).$executeRaw === "function") {
            const { sql, identifier } = storageSql();
            const table = identifier("ConnectedServiceAuthGroupMember");
            const idCol = identifier("id");
            const stateJsonCol = identifier("stateJson");
            const updatedAtCol = identifier("updatedAt");
            const now = new Date();
            for (const chunk of portableQueryChunks({ values: changedMembers, bindingsPerValue: 3, fixedBindings: 2 })) {
                const stateCases = sql.join(chunk.map(member => sql.sql`WHEN ${member.id} THEN ${member.stateJson}`), " ");
                const idList = sql.join(chunk.map(member => sql.sql`${member.id}`));
                await tx.$executeRaw(sql.sql`
                    UPDATE ${table}
                    SET ${stateJsonCol} = CASE ${idCol} ${stateCases} ELSE ${stateJsonCol} END,
                        ${updatedAtCol} = ${now}
                    WHERE ${idCol} IN (${idList})
                `);
            }
        } else {
            for (const member of changedMembers) {
                await tx.connectedServiceAuthGroupMember.update({
                    where: { id: member.id },
                    data: { stateJson: member.stateJson },
                });
            }
        }
        return await finishQualifiedGroupMutation(tx, {
            accountId: params.accountId,
            service: patch.service,
            groupId: patch.groupId,
        });
    });
}

async function admitBorrowedGroupMemberInTx(tx: Tx, input: Readonly<{
    accountId: string;
    service: QualifiedConnectedAccountServiceRef;
    source: TeamCredentialPoolSource;
}>): Promise<boolean> {
    const entitlement = await resolveTeamCredentialEntitlementInTx(tx, {
        accountId: input.accountId, resourceId: input.source.resourceId,
    });
    if (!entitlement.ok || !entitlement.mayBroker) return false;
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.source.resourceId, teamId: input.source.teamId, revision: entitlement.resourceRevision },
        select: { sourceBindingJson: true },
    });
    if (!resource) return false;
    const source = readTeamCredentialSourceBinding(resource.sourceBindingJson);
    const upstream = readTeamCredentialPoolMemberService(source.success ? source.data : null);
    return upstream?.pluginId === input.service.pluginId && upstream.localId === input.service.localId;
}

async function mutateQualifiedGroupMember(
    params: Readonly<{
        accountId: string;
        mutation: unknown;
        operation: "create" | "update";
        expectedIncarnation?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    const mutation = params.operation === "create"
        ? QualifiedConnectedAccountGroupMemberAddV4Schema.parse(params.mutation)
        : QualifiedConnectedAccountGroupMemberMutationV4Schema.parse(params.mutation);
    try {
        return await inTx(async (tx) => {
            await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'content' });
            const admission = await readQualifiedGroupMutationAdmissionInTx(tx, {
                accountId: params.accountId,
                service: mutation.group.service,
                groupId: mutation.group.groupId,
                expectedIncarnation: params.expectedIncarnation,
            });
            if (admission.status !== "current") return admission;
            const current = admission.current;
            if (
                mutation.expectedGeneration !== current.generation
            ) {
                return {
                    status: "generation_superseded",
                    generation: current.generation,
                };
            }
            if (
                mutation.expectedRuntimeStateRevision !== undefined
                && mutation.expectedRuntimeStateRevision
                    !== current.runtimeStateRevision
            ) {
                return {
                    status: "superseded",
                    runtimeStateRevision: current.runtimeStateRevision,
                };
            }
            const existing = current.members.find(member => "teamCredential" in mutation
                ? member.teamCredentialResourceId === mutation.teamCredential.resourceId
                    && member.teamCredentialResource?.teamId === mutation.teamCredential.teamId
                : matchesGroupMember(member, mutation));
            if (params.operation === "create" && existing) {
                return { status: "already_exists" };
            }
            if (params.operation === "update" && !existing) {
                return { status: "member_not_found" };
            }
            if (mutation.state !== undefined && mutation.expectedRuntimeStateRevision === undefined) {
                return { status: "superseded", runtimeStateRevision: current.runtimeStateRevision };
            }
            let createdActive: GroupMemberSelector | null = null;
            let createdMemberLegacyProfileId: string | null = null;
            if (params.operation === "create") {
                const details = {
                    groupDbId: current.id,
                    accountId: params.accountId,
                    qualifiedServiceDigest: current.qualifiedServiceDigest,
                    qualifiedGroupDigest: current.qualifiedGroupDigest,
                    priority: mutation.priority ?? 100,
                    enabled: mutation.enabled ?? true,
                    stateJson: encodeStoredState(ConnectedServiceAuthGroupMemberStateV1Schema, mutation.state ?? {}),
                };
                if ("teamCredential" in mutation) {
                    if (!await admitBorrowedGroupMemberInTx(tx, {
                        accountId: params.accountId, service: mutation.group.service, source: mutation.teamCredential,
                    })) return { status: "member_not_found" };
                    const created = await tx.connectedServiceAuthGroupMember.create({
                        data: { ...details, teamCredentialResourceId: mutation.teamCredential.resourceId },
                        select: { id: true },
                    });
                    createdActive = { memberKey: created.id };
                } else if ("connectedAccountId" in mutation) {
                    const qualifiedIdentityDigest = createQualifiedConnectedAccountIdentityDigest({
                        service: mutation.group.service, accountId: mutation.connectedAccountId,
                    });
                    const credential = await tx.serviceAccountToken.findUnique({
                        where: { accountId_qualifiedIdentityDigest: { accountId: params.accountId, qualifiedIdentityDigest } },
                        select: QUALIFIED_GROUP_MEMBER_CREDENTIAL_SELECT,
                    });
                    if (!credential || credential.qualifiedServiceDigest !== current.qualifiedServiceDigest) {
                        return { status: "member_not_found" };
                    }
                    if (resolveQualifiedConnectedAccountStoredMetadata({ rowId: credential.id, metadata: credential.metadata })
                        .revisionSemantics === "legacy_unfenced") {
                        return { status: "source_superseded" };
                    }
                    createdMemberLegacyProfileId = credential.profileId;
                    await tx.connectedServiceAuthGroupMember.create({
                        data: {
                            ...details,
                            credentialId: credential.id,
                            qualifiedIdentityDigest: credential.qualifiedIdentityDigest,
                            vendor: current.vendor,
                            groupId: current.vendor === null ? null : current.groupId,
                            profileId: current.vendor === null ? null : credential.profileId,
                        },
                    });
                    createdActive = { connectedAccountId: mutation.connectedAccountId };
                }
            }
            const active = readGroupActiveSelection(current);
            const shouldReplaceActiveAccount = params.operation === "update"
                && existing !== undefined
                && mutation.enabled === false
                && active !== null && matchesGroupMember(existing, active);
            // A pool with no member in use takes the first enabled one in its order as soon as it has one,
            // so it works for Agents and for people it is shared with without a further step.
            const turnedOn = params.operation === "create" ? mutation.enabled !== false : mutation.enabled === true;
            const firstEnabledOther = current.members.find(candidate => candidate.id !== existing?.id && candidate.enabled);
            const turnedOnPriority = mutation.priority ?? existing?.priority ?? 100;
            const initialActive = active !== null || !turnedOn ? null
                : firstEnabledOther && firstEnabledOther.priority <= turnedOnPriority
                    ? { selection: readGroupMemberSelection(firstEnabledOther), legacyProfileId: firstEnabledOther.credential?.profileId }
                    : existing
                        ? { selection: readGroupMemberSelection(existing), legacyProfileId: existing.credential?.profileId }
                        : { selection: createdActive, legacyProfileId: createdMemberLegacyProfileId };
            const fallbackActiveMember = shouldReplaceActiveAccount ? firstEnabledOther : undefined;
            const clearedAutomaticDisableState = (
                params.operation === "update"
                && existing !== undefined
                && mutation.enabled === true
                && existing.enabled === false
            )
                ? (() => {
                    const state = ConnectedServiceAuthGroupMemberStateV1Schema.parse(
                        mutation.state
                            ?? (existing.stateJson === null
                                ? {}
                                : JSON.parse(existing.stateJson)),
                    );
                    return state.autoDisabledReason === "model_not_entitled"
                        ? clearConnectedServiceAuthGroupMemberRuntimeBlockers(state)
                        : null;
                })()
                : null;
            if (params.operation === "update" && existing) {
                await tx.connectedServiceAuthGroupMember.update({
                    where: { id: existing.id },
                    data: {
                        ...(mutation.priority !== undefined
                            ? { priority: mutation.priority }
                            : {}),
                        ...(mutation.enabled !== undefined
                            ? { enabled: mutation.enabled }
                            : {}),
                        ...(clearedAutomaticDisableState !== null
                            ? {
                                stateJson: encodeStoredState(
                                    ConnectedServiceAuthGroupMemberStateV1Schema,
                                    clearedAutomaticDisableState,
                                ),
                            }
                            : mutation.state !== undefined
                            ? {
                                stateJson: encodeStoredState(
                                    ConnectedServiceAuthGroupMemberStateV1Schema,
                                    mutation.state,
                                ),
                            }
                            : {}),
                    },
                });
            }
            const updated = await tx.connectedServiceAuthGroup.updateMany({
                where: {
                    id: current.id,
                    generation: current.generation,
                    runtimeStateRevision: current.runtimeStateRevision,
                },
                data: {
                    generation: { increment: 1 },
                    ...(shouldReplaceActiveAccount
                        ? encodeQualifiedGroupActiveMemberData({
                            currentStateJson: current.stateJson,
                            previous: active,
                            next: fallbackActiveMember ? readGroupMemberSelection(fallbackActiveMember) : null,
                            legacyProfileId: current.vendor === null ? null : fallbackActiveMember?.credential?.profileId,
                        })
                        : {}),
                    ...(initialActive
                        ? encodeQualifiedGroupActiveMemberData({
                            currentStateJson: current.stateJson,
                            previous: active,
                            next: initialActive.selection,
                            legacyProfileId: current.vendor === null ? null : initialActive.legacyProfileId,
                        })
                        : {}),
                    ...(mutation.state !== undefined
                        ? { runtimeStateRevision: { increment: 1 } }
                        : {}),
                },
            });
            if (updated.count !== 1) {
                throw new QualifiedGroupMemberCasConflictError();
            }
            return await finishQualifiedGroupMutation(tx, {
                accountId: params.accountId,
                service: mutation.group.service,
                groupId: mutation.group.groupId,
            });
        });
    } catch (error) {
        if (error instanceof QualifiedGroupMemberCasConflictError) {
            return await settleQualifiedGroupMemberCasConflict({
                accountId: params.accountId,
                service: mutation.group.service,
                groupId: mutation.group.groupId,
                expectedGeneration: mutation.expectedGeneration,
                expectedIncarnation: params.expectedIncarnation,
            });
        }
        if (isPrismaErrorCode(error, "P2002")) {
            return { status: "already_exists" };
        }
        if (isPrismaErrorCode(error, "P2003")) {
            const latestAdmission =
                await readQualifiedGroupMutationAdmissionInTx(db, {
                    accountId: params.accountId,
                    service: mutation.group.service,
                    groupId: mutation.group.groupId,
                    expectedIncarnation: params.expectedIncarnation,
                });
            if (latestAdmission.status === "incarnation_superseded") {
                return { status: "incarnation_superseded" };
            }
            const latest = latestAdmission.status === "current"
                ? latestAdmission.current
                : null;
            return latest
                ? { status: "member_not_found" }
                : { status: "not_found" };
        }
        throw error;
    }
}

export async function createQualifiedConnectedAccountGroupMember(
    params: Readonly<{
        accountId: string;
        mutation: unknown;
        expectedIncarnation?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    return await mutateQualifiedGroupMember({
        ...params,
        operation: "create",
    });
}

export async function updateQualifiedConnectedAccountGroupMember(
    params: Readonly<{
        accountId: string;
        mutation: unknown;
        expectedIncarnation?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    return await mutateQualifiedGroupMember({
        ...params,
        operation: "update",
    });
}

export async function deleteQualifiedConnectedAccountGroupMember(
    params: Readonly<{
        accountId: string;
        mutation: unknown;
        expectedIncarnation?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    const mutation =
        QualifiedConnectedAccountGroupMemberDeleteV4Schema.parse(
            params.mutation,
        );
    try {
        return await inTx(async (tx) => {
            await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'content' });
            const admission = await readQualifiedGroupMutationAdmissionInTx(tx, {
                accountId: params.accountId,
                service: mutation.group.service,
                groupId: mutation.group.groupId,
                expectedIncarnation: params.expectedIncarnation,
            });
            if (admission.status !== "current") return admission;
            const current = admission.current;
            if (
                mutation.expectedGeneration !== current.generation
            ) {
                return {
                    status: "generation_superseded",
                    generation: current.generation,
                };
            }
            if (
                mutation.expectedRuntimeStateRevision !== undefined
                && mutation.expectedRuntimeStateRevision
                    !== current.runtimeStateRevision
            ) {
                return {
                    status: "superseded",
                    runtimeStateRevision: current.runtimeStateRevision,
                };
            }
            const member = current.members.find(candidate => matchesGroupMember(candidate, mutation));
            if (!member) return { status: "member_not_found" };
            const fallback = current.members.find(candidate => candidate.id !== member.id && candidate.enabled);
            await tx.connectedServiceAuthGroupMember.delete({ where: { id: member.id } });
            if (member.credentialId !== null) {
                await tx.connectedServiceUsageSource.deleteMany({
                    where: {
                        accountId: params.accountId,
                        credentialId: member.credentialId,
                        bindingKind: "group_member",
                        groupId: current.groupId,
                    },
                });
            }
            const active = readGroupActiveSelection(current);
            const wasActive = active !== null && matchesGroupMember(member, active);
            const updated =
                await tx.connectedServiceAuthGroup.updateMany({
                    where: {
                        id: current.id,
                        generation: current.generation,
                        runtimeStateRevision:
                            current.runtimeStateRevision,
                    },
                    data: {
                        generation: { increment: 1 },
                        ...(wasActive
                            ? encodeQualifiedGroupActiveMemberData({
                                currentStateJson: current.stateJson,
                                previous: active,
                                next: fallback ? readGroupMemberSelection(fallback) : null,
                                legacyProfileId: current.vendor === null ? null : fallback?.credential?.profileId,
                            })
                            : {}),
                    },
                });
            if (updated.count !== 1) {
                throw new QualifiedGroupMemberCasConflictError();
            }
            return await finishQualifiedGroupMutation(tx, {
                accountId: params.accountId,
                service: mutation.group.service,
                groupId: mutation.group.groupId,
            });
        });
    } catch (error) {
        if (!(error instanceof QualifiedGroupMemberCasConflictError)) {
            throw error;
        }
        return await settleQualifiedGroupMemberCasConflict({
            accountId: params.accountId,
            service: mutation.group.service,
            groupId: mutation.group.groupId,
            expectedGeneration: mutation.expectedGeneration,
            expectedIncarnation: params.expectedIncarnation,
        });
    }
}

export async function setQualifiedConnectedAccountGroupActiveAccount(
    params: Readonly<{
        accountId: string;
        mutation: unknown;
        expectedIncarnation?: string | null;
    }>,
): Promise<QualifiedConnectedAccountGroupMutationResult> {
    const mutation =
        QualifiedConnectedAccountGroupActiveAccountV4Schema.parse(
            params.mutation,
        );
    return await inTx(async (tx) => {
        await acquireAccountCredentialSourceTeamAdmissionInTx(tx, { accountId: params.accountId, intent: 'content' });
        const admission = await readQualifiedGroupMutationAdmissionInTx(tx, {
            accountId: params.accountId,
            service: mutation.group.service,
            groupId: mutation.group.groupId,
            expectedIncarnation: params.expectedIncarnation,
        });
        if (admission.status !== "current") return admission;
        const current = admission.current;
        if (
            mutation.expectedGeneration !== current.generation
        ) {
            return {
                status: "generation_superseded",
                generation: current.generation,
            };
        }
        if (
            mutation.expectedRuntimeStateRevision !== undefined
            && mutation.expectedRuntimeStateRevision
                !== current.runtimeStateRevision
        ) {
            return {
                status: "superseded",
                runtimeStateRevision: current.runtimeStateRevision,
            };
        }
        const active = readGroupActiveSelection(current);
        if (mutation.expectedSource !== undefined) {
            const sourceMember = active && current.members.find(candidate => matchesGroupMember(candidate, active));
            const sourceCredential = sourceMember ? sourceMember.credential : null;
            if (
                sourceCredential?.connectedAccountId
                    !== mutation.expectedSource.connectedAccountId
                || !sourceCredential
                || typeof sourceCredential.id !== "string"
                || resolveQualifiedConnectedAccountStoredMetadata({
                    rowId: sourceCredential.id,
                    metadata: sourceCredential.metadata,
                }).credentialRevision
                    !== mutation.expectedSource.credentialRevision
                || (sourceCredential.configurationRevision ?? null)
                    !== mutation.expectedSource.configurationRevision
            ) {
                return { status: "source_superseded" };
            }
        }
        const member = current.members.find(candidate => matchesGroupMember(candidate, mutation));
        if (!member) return { status: "member_not_found" };
        if (!member.enabled) return { status: "member_disabled" };
        if (
            member.credential && resolveQualifiedConnectedAccountStoredMetadata({
                rowId: member.credential.id,
                metadata: member.credential.metadata,
            }).revisionSemantics === "legacy_unfenced"
        ) {
            return { status: "source_superseded" };
        }
        const runtimeBlocker =
            readConnectedServiceManualActiveProfileRuntimeBlocker(
                parseStoredJson(
                    ConnectedServiceAuthGroupMemberStateV1Schema,
                    member.stateJson,
                ),
                Date.now(),
            );
        if (
            runtimeBlocker !== null
            && mutation.overrideRuntimeCooldown !== true
        ) {
            return {
                status: "runtime_cooldown",
                ...runtimeBlocker,
            };
        }
        const updated = await tx.connectedServiceAuthGroup.updateMany({
            where: {
                id: current.id,
                generation: current.generation,
                runtimeStateRevision: current.runtimeStateRevision,
            },
            data: {
                ...encodeQualifiedGroupActiveMemberData({
                    currentStateJson: current.stateJson,
                    previous: active,
                    next: mutation,
                    legacyProfileId: current.vendor === null ? null : member.credential?.profileId,
                    switchReason: mutation.switchReason ?? "manual",
                }),
                generation: { increment: 1 },
            },
        });
        if (updated.count !== 1) {
            const latestAdmission =
                await readQualifiedGroupMutationAdmissionInTx(tx, {
                    accountId: params.accountId,
                    service: mutation.group.service,
                    groupId: mutation.group.groupId,
                    expectedIncarnation: params.expectedIncarnation,
                });
            if (latestAdmission.status !== "current") return latestAdmission;
            const latest = latestAdmission.current;
            if (latest.generation !== current.generation) {
                return {
                    status: "generation_superseded",
                    generation: latest.generation,
                };
            }
            return {
                status: "superseded",
                runtimeStateRevision: latest.runtimeStateRevision,
            };
        }
        return await finishQualifiedGroupMutation(tx, {
            accountId: params.accountId,
            service: mutation.group.service,
            groupId: mutation.group.groupId,
        });
    });
}
