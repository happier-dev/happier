import { type ConnectedServiceCredentialHealthV1, type ConnectedServiceCredentialRevisionV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { type ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import { type QualifiedConnectedAccountGroupV4, type QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import type { Tx } from "@/storage/inTx";
import { storageSql } from "@/storage/storageSql";
import { projectGroupPolicyForFeature } from '../connect/qualifiedConnectedAccounts/groupPolicyProjection';
import { collectLegacyConnectedServiceVendorKeysFromRows } from "../connect/legacyConnectedServiceVendors";
import {
    listAllQualifiedConnectedAccountsForLegacyProjectionInTx,
} from "../connect/qualifiedConnectedAccounts/credentialRepository";
import {
    resolveLegacyServiceIdForQualifiedConnectedAccountService,
} from "../connect/qualifiedConnectedAccounts/identity";
import {
    listAllQualifiedConnectedAccountGroupsInTx,
} from "../connect/qualifiedConnectedAccounts/groupRepository";

type ConnectedServiceProfileStatus =
    | "connected"
    | "refreshing"
    | "needs_reauth"
    | "refresh_failed_retryable";

export type ConnectedServiceProfileProjection = Readonly<{
    profileId: string;
    status: ConnectedServiceProfileStatus;
    kind: "oauth" | "token" | null;
    providerEmail: string | null;
    providerAccountId: string | null;
    expiresAt: number | null;
    lastUsedAt: number | null;
    health: ConnectedServiceCredentialHealthV1 | null;
}>;

export type ConnectedServiceGroupProjection = Readonly<{
    groupId: string;
    displayName: string | null;
    activeProfileId: string | null;
    generation: number;
    memberProfileIds: string[];
}>;

export type ConnectedServiceServiceProjection = Readonly<{
    serviceId: ConnectedServiceId;
    profiles: ConnectedServiceProfileProjection[];
    groups: ConnectedServiceGroupProjection[];
}>;

export type AccountConnectedServicesProjection = Readonly<{
    connectedServices: string[];
    connectedServicesV2: ConnectedServiceServiceProjection[];
    connectedServiceCredentialRevisionsV1: Array<Readonly<{
        serviceId: ConnectedServiceId;
        profileId: string;
        credentialRevision: ConnectedServiceCredentialRevisionV1;
    }>>;
    connectedAccountsV4: QualifiedConnectedAccountProfileV4[];
    connectedAccountGroupsV4: QualifiedConnectedAccountGroupV4[];
}>;

type AccountConnectedServicesProjectionStorage = Pick<Tx, "serviceAccountToken" | "connectedServiceAuthGroup" | "connectedServiceAuthGroupMember" | "$queryRaw">;

type QualifiedConnectedAccountLegacyProjection = Awaited<
    ReturnType<
        typeof listAllQualifiedConnectedAccountsForLegacyProjectionInTx
    >
>[number];

function addAccountProfilesToServices(params: Readonly<{
    accounts: ReadonlyArray<QualifiedConnectedAccountLegacyProjection>;
    servicesById: Map<ConnectedServiceId, ConnectedServiceServiceProjection>;
}>): void {
    for (const projection of params.accounts) {
        const account = projection.account;
        const serviceId =
            resolveLegacyServiceIdForQualifiedConnectedAccountService(
                account.ref.service,
            );
        if (!serviceId) continue;
        const existing = params.servicesById.get(serviceId) ?? {
            serviceId,
            profiles: [],
            groups: [],
        };
        existing.profiles.push({
            profileId: account.ref.accountId,
            status: account.status,
            kind: projection.legacyCredentialKind,
            providerEmail: account.providerIdentity?.email ?? null,
            providerAccountId: account.providerIdentity?.accountId ?? null,
            expiresAt: account.expiresAt ?? null,
            lastUsedAt: account.lastUsedAt ?? null,
            health: projection.health,
        });
        params.servicesById.set(serviceId, existing);
    }
}

function addAuthGroupsToServices(params: Readonly<{
    groups: readonly QualifiedConnectedAccountGroupV4[];
    servicesById: Map<ConnectedServiceId, ConnectedServiceServiceProjection>;
}>): void {
    for (const group of params.groups) {
        if (group.members.some(member => "teamCredential" in member)) continue;
        const serviceId =
            resolveLegacyServiceIdForQualifiedConnectedAccountService(
                group.ref.service,
            );
        if (!serviceId) continue;
        const existing = params.servicesById.get(serviceId) ?? {
            serviceId,
            profiles: [],
            groups: [],
        };
        const memberProfileIds = group.members
            .flatMap(member => member.enabled && "connectedAccountId" in member ? [member.connectedAccountId] : []);
        existing.groups.push({
            groupId: group.ref.groupId,
            displayName: group.displayName,
            activeProfileId: group.activeConnectedAccountId,
            generation: group.generation,
            memberProfileIds,
        });
        params.servicesById.set(serviceId, existing);
    }
}

function toSqlPresenceBoolean(value: unknown): boolean | null {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "bigint") return value !== 0n;
    return null;
}

async function readAccountConnectedServicesRowsInTx(params: Readonly<{
    tx: AccountConnectedServicesProjectionStorage;
    accountId: string;
}>): Promise<Readonly<{
    accountProjections: QualifiedConnectedAccountLegacyProjection[];
    rawGroups: QualifiedConnectedAccountGroupV4[];
}>> {
    let hasTokens = true;
    let hasGroups = true;
    if (typeof params.tx.$queryRaw === "function") {
        const { sql, identifier } = storageSql();
        const tokenTable = identifier("ServiceAccountToken");
        const groupTable = identifier("ConnectedServiceAuthGroup");
        const accountIdCol = identifier("accountId");
        const hasTokensAlias = identifier("hasTokens");
        const hasGroupsAlias = identifier("hasGroups");
        const rows = await params.tx.$queryRaw<Array<{ hasTokens: unknown; hasGroups: unknown }>>(
            sql.sql`SELECT
                EXISTS(SELECT 1 FROM ${tokenTable} WHERE ${accountIdCol} = ${params.accountId}) AS ${hasTokensAlias},
                EXISTS(SELECT 1 FROM ${groupTable} WHERE ${accountIdCol} = ${params.accountId}) AS ${hasGroupsAlias}`,
        );
        const presence = Array.isArray(rows) ? rows[0] : undefined;
        const parsedTokens = presence ? toSqlPresenceBoolean(presence.hasTokens) : null;
        const parsedGroups = presence ? toSqlPresenceBoolean(presence.hasGroups) : null;
        if (parsedTokens !== null && parsedGroups !== null) {
            hasTokens = parsedTokens;
            hasGroups = parsedGroups;
        }
    }
    if (!hasTokens && !hasGroups) {
        return { accountProjections: [], rawGroups: [] };
    }
    const accountProjections = hasTokens
        ? await listAllQualifiedConnectedAccountsForLegacyProjectionInTx(
            params.tx,
            { accountId: params.accountId },
        )
        : [];
    const rawGroups = hasGroups
        ? await listAllQualifiedConnectedAccountGroupsInTx(
            params.tx,
            { accountId: params.accountId },
        )
        : [];
    return { accountProjections, rawGroups };
}

export async function buildAccountConnectedAccountsV4Projection(params: Readonly<{
    tx: AccountConnectedServicesProjectionStorage;
    accountId: string;
    env: NodeJS.ProcessEnv;
}>): Promise<Pick<AccountConnectedServicesProjection, 'connectedAccountsV4' | 'connectedAccountGroupsV4'>> {
    const { accountProjections, rawGroups } = await readAccountConnectedServicesRowsInTx(params);
    return {
        connectedAccountsV4: accountProjections.map((projection) => projection.account),
        connectedAccountGroupsV4: rawGroups.map(projectGroupPolicyForFeature(params.env)),
    };
}

export async function buildAccountConnectedServicesProjection(params: Readonly<{
    tx: AccountConnectedServicesProjectionStorage;
    accountId: string;
    includeGroups: boolean;
    env: NodeJS.ProcessEnv;
}>): Promise<AccountConnectedServicesProjection> {
    const { accountProjections, rawGroups } = await readAccountConnectedServicesRowsInTx(params);
    if (accountProjections.length === 0 && rawGroups.length === 0) {
        return {
            connectedServices: [],
            connectedServicesV2: [],
            connectedServiceCredentialRevisionsV1: [],
            connectedAccountsV4: [],
            connectedAccountGroupsV4: [],
        };
    }
    const servicesById = new Map<ConnectedServiceId, ConnectedServiceServiceProjection>();
    addAccountProfilesToServices({
        accounts: accountProjections,
        servicesById,
    });
    const connectedAccountsV4 = accountProjections.map(
        (projection) => projection.account,
    );
    const connectedAccountGroupsV4 = rawGroups.map(projectGroupPolicyForFeature(params.env));
    if (params.includeGroups) {
        addAuthGroupsToServices({
            groups: connectedAccountGroupsV4,
            servicesById,
        });
    }

    return {
        connectedServices: collectLegacyConnectedServiceVendorKeysFromRows(
            accountProjections.flatMap(({ account }) => {
                const vendor =
                    resolveLegacyServiceIdForQualifiedConnectedAccountService(
                        account.ref.service,
                    );
                return vendor === null
                    ? []
                    : [{
                        vendor,
                        profileId: account.ref.accountId,
                    }];
            }),
        ),
        connectedServicesV2: Array.from(servicesById.values()),
        connectedServiceCredentialRevisionsV1:
            accountProjections.flatMap((projection) => {
                if (
                    !projection.publishLegacyCredentialRevision
                    || projection.account.revisionSemantics !== "revisioned"
                ) {
                    return [];
                }
                const serviceId =
                    resolveLegacyServiceIdForQualifiedConnectedAccountService(
                        projection.account.ref.service,
                    );
                return serviceId === null
                    ? []
                    : [{
                        serviceId,
                        profileId: projection.account.ref.accountId,
                        credentialRevision:
                            projection.account.credentialRevision,
                    }];
        }),
        connectedAccountsV4,
        connectedAccountGroupsV4,
    };
}
