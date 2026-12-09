import { randomUUID } from "node:crypto";

import { getDbProviderFromEnv, type TransactionClient } from "@/storage/prisma";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { readStoredTextByteLength } from "@/storage/storedContent";
import { storageSql, storedDateTimestamp } from "@/storage/storageSql";
import {
    AccountSettingsV2HistoryMutationRequestSchema,
    type AccountSettingsV2HistoryMutationRequest,
    type AccountSettingsV2HistoryMutationResponse,
} from "@happier-dev/protocol/account/settings/accountSettingsApiV2";
import { LEGACY_ROLE_GUIDANCE_HISTORY_ROOTS_V1, normalizeTransferredAccountSettingsHistoryV1 } from "@happier-dev/protocol/account/settings/accountSettingsHistoryRestoreV1";
import { listTransferredProfileIdsV1, PROFILE_TRANSFERRED_SOURCE_ROOTS_V1 } from "@happier-dev/protocol/profiles/read";
import { sameStrictJsonValue } from "@happier-dev/protocol/json/strictJsonValue";
import type { AccountSettingsStoredContentEnvelope } from "@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { readAccountScopedWritePolicyRejectionInTx } from "@/app/encryption/accountScopedWritePolicy";
import { profileTransferDomain } from "@/app/account/profiles/profileTransferControl";
import { validateSavedSecretHistoryTransferProofsInTx } from "@/app/account/savedSecrets/savedSecretResourceService";
import { promptLibraryRowDomain } from "@/app/account/prompts/promptLibraryRows";
import { PROMPT_LIBRARY_RETAINED_ROOTS_V1 } from "@happier-dev/protocol/prompts/library/promptLibraryCatalogV1";
import { buildPromptLibraryPhysicalKeyV1, type PromptLibraryContentV1 } from "@happier-dev/protocol/prompts/library/promptLibraryRowsV1";
import { PlainAccountSettingsStorageUnavailableError, storePlainAccountSettingsDbValue } from "@/app/encryption/accountSettingsStorage";
import { connectedAccountCatalogRowDomain } from "@/app/account/connectedAccounts/configurationRows";
import {
    buildConnectedAccountCatalogPhysicalKeyV1,
    CONNECTED_ACCOUNT_CATALOG_RETAINED_ROOTS_V1,
    CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1,
    parseConnectedAccountCatalogMigrationContentV1,
} from "@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1";
import { providerConnectionsRowDomain } from "@/app/account/providers/connectionRows";
import { PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, parseProviderConnectionsMigrationContentV1 } from "@happier-dev/protocol/providers/connections/connectionRowsV1";
import { mcpServerCatalogRowDomain } from "@/app/account/mcp/serverRows";
import { MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, parseMcpServerCatalogMigrationContentV1 } from "@happier-dev/protocol/mcp/servers/serverRowsV1";
import { configuredAgentCatalogRowDomain } from "@/app/account/agents/configuredAgentRows";
import { ACP_CATALOG_ACCOUNT_ROW_KEY_V1, parseAcpCatalogMigrationContentV1 } from "@happier-dev/protocol/acp/catalog/catalogRowsV1";
import { notificationChannelCatalogRowDomain } from '@/app/account/notifications/channelRows';
import { NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { remoteHostRowDomain } from '@/app/account/remoteHosts/remoteHostRows';
import { REMOTE_HOST_ACCOUNT_KV_KEY_V1, openRemoteHostCatalogContentV1, type StoredRemoteHostCatalogContentV1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { connectedPresentationRowDomain, connectedAcknowledgementsRowDomain } from '@/app/account/connectedAccounts/presentationRows';
import {
    CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1,
    CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1,
    CONNECTED_PRESENTATION_SOURCE_ROOTS_V1,
    CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1,
    openConnectedPresentationContentV1,
    openConnectedAcknowledgementsContentV1,
    type StoredConnectedPresentationContentV1,
    type StoredConnectedAcknowledgementsContentV1,
} from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { PROFILE_TRANSFER_ACCOUNT_KV_KEY } from "@/app/kv/accountScopedKv";
import {
    readReservedAccountScopedKvRowWithModeInTx,
    readReservedAccountScopedKvRowsWithModeInTx,
    type ReservedAccountScopedKvRowDomain,
    type ReservedAccountScopedKvRowReadResult,
} from "@/app/kv/reservedAccountScopedKvRow";
import type { ProfileTransferContentV1 } from "@happier-dev/protocol/profiles/profileTransferV1";

import {
    ACCOUNT_SETTINGS_HISTORY_MAX_AGGREGATE_BYTES,
    resolveAccountSettingsHistoryLimitFromEnv,
} from "./accountSettingsHistoryConfig";
import {
    classifyAccountSettingsSnapshotContent,
    resolveAccountSettingsSnapshotContentKind,
    encodeAccountSettingsSnapshotDbValue,
    accountSettingsSnapshotToContent,
    type AccountSettingsSnapshotEncryptionMode,
} from "./accountSettingsHistoryContent";

export type AccountSettingsSnapshotInput = Readonly<{
    accountId: string;
    version: number;
    settingsDbValue: string | null;
    encryptionMode: AccountSettingsSnapshotEncryptionMode;
}>;

/** One exact retained version, serialized with Settings writers and Account mode transitions. */
export async function mutateAccountSettingsHistorySnapshotInTx(input: Readonly<{
    tx: TransactionClient;
    accountId: string;
    version: number;
    mutation: AccountSettingsV2HistoryMutationRequest;
}>): Promise<AccountSettingsV2HistoryMutationResponse> {
    const parsed = AccountSettingsV2HistoryMutationRequestSchema.safeParse(input.mutation);
    if (!parsed.success) return { status: "invalid_content" };
    const mutation = parsed.data;
    const fence = await acquireAccountEncryptionTransitionFenceInTx(input.tx, input.accountId, "content", { includeSettings: true });
    if (fence.status !== "ready") return { status: "storage_unavailable" };
    const expected = mutation.expectedEncryptionCurrentness;
    if (fence.account.settingsVersion !== mutation.expectedSettingsVersion
        || fence.account.currentness.encryptionMode !== expected.mode
        || fence.account.signingKeyFingerprint !== expected.signingKeyFingerprint
        || fence.account.contentKeyFingerprint !== expected.contentKeyFingerprint) return { status: "conflict" };
    const mode = fence.account.currentness.encryptionMode;
    if (mutation.operation.kind === "purge") {
        const transfer = await readReservedAccountScopedKvRowWithModeInTx(input.tx, {
            accountId: input.accountId,
            mode,
            physicalKey: PROFILE_TRANSFER_ACCOUNT_KV_KEY,
            domain: profileTransferDomain,
        });
        if (transfer.status !== "present" && transfer.status !== "deleted" && transfer.status !== "absent") {
            return { status: "storage_unavailable" };
        }
        if ((transfer.status === "absent" ? "absent" : transfer.revision) !== mutation.expectedProfileTransferRevision) {
            return { status: "conflict" };
        }
        const snapshot = await input.tx.accountSettingsSnapshot.findUnique({
            where: { accountId_version: { accountId: input.accountId, version: input.version } },
        });
        if (!snapshot) return { status: "not_found" };
        const deleted = await input.tx.accountSettingsSnapshot.deleteMany({
            where: {
                accountId: input.accountId,
                version: input.version,
                encryptionMode: snapshot.encryptionMode,
                settingsDbValue: snapshot.settingsDbValue,
                settingsDbValueBytes: snapshot.settingsDbValueBytes,
            },
        });
        return { status: deleted.count === 1 ? "applied" : "conflict" };
    }
    const operation = mutation.operation;
    // Profile transfer and prompt rows are distinct authorities. Shared stack
    // history is contracted by activated surface keys, never a whole-root claim.
    const profileRoots = new Set<string>(PROFILE_TRANSFERRED_SOURCE_ROOTS_V1);
    const promptKeys = operation.transferredPromptLibraryKeys ?? [];
    if (new Set(promptKeys).size !== promptKeys.length) return { status: "invalid_content" };
    const promptRoots = new Set<string | null>(promptKeys.filter(key => key !== "coding" && key !== "voice")
        .map(key => PROMPT_LIBRARY_RETAINED_ROOTS_V1[key]));
    const roleTransfers = operation.legacyRoleArtifactTransfers;
    const guidanceRoots = new Set<string>(roleTransfers === undefined ? [] : LEGACY_ROLE_GUIDANCE_HISTORY_ROOTS_V1);
    const claimedGuidanceRoots = operation.removedRoots.filter(root => guidanceRoots.has(root));
    const claimedProfileRoots = operation.removedRoots.filter(root => profileRoots.has(root));
    const claimsProfiles = claimedProfileRoots.length > 0;
    const privateRevisions = operation.transferredPrivateCatalogRevisions ?? {};
    const privateRoots = new Set<string>();
    if (Object.keys(privateRevisions).some(key => key !== "connectedConfigurations" && key !== "connectedPurposes" && key !== "notificationChannels" && key !== "remoteHosts"
        && key !== 'connectedPresentation' && key !== 'connectedAcknowledgements'
        && key !== "providerConnections" && key !== "mcp" && key !== "acp")) {
        return { status: "invalid_content" };
    }

    // Batch profile transfer control + all requested private catalog rows + all prompt rows
    // into one UserKVStore set read reusing the already-admitted Account mode from `fence`.
    const kvReadItems: Array<Readonly<{ physicalKey: string; domain: ReservedAccountScopedKvRowDomain<unknown> }>> = [
        { physicalKey: PROFILE_TRANSFER_ACCOUNT_KV_KEY, domain: profileTransferDomain as ReservedAccountScopedKvRowDomain<unknown> },
    ];
    if (privateRevisions.providerConnections !== undefined) {
        kvReadItems.push({ physicalKey: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, domain: providerConnectionsRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
    }
    if (privateRevisions.mcp !== undefined) {
        kvReadItems.push({ physicalKey: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, domain: mcpServerCatalogRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
    }
    if (privateRevisions.acp !== undefined) {
        kvReadItems.push({ physicalKey: ACP_CATALOG_ACCOUNT_ROW_KEY_V1, domain: configuredAgentCatalogRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
    }
    const configurationsPhysicalKey = buildConnectedAccountCatalogPhysicalKeyV1("configurations");
    const purposesPhysicalKey = buildConnectedAccountCatalogPhysicalKeyV1("purposes");
    if (privateRevisions.connectedConfigurations !== undefined) {
        kvReadItems.push({ physicalKey: configurationsPhysicalKey, domain: connectedAccountCatalogRowDomain("configurations") as ReservedAccountScopedKvRowDomain<unknown> });
    }
    if (privateRevisions.connectedPurposes !== undefined) {
        kvReadItems.push({ physicalKey: purposesPhysicalKey, domain: connectedAccountCatalogRowDomain("purposes") as ReservedAccountScopedKvRowDomain<unknown> });
    }
    if (privateRevisions.remoteHosts !== undefined) {
        kvReadItems.push({ physicalKey: REMOTE_HOST_ACCOUNT_KV_KEY_V1, domain: remoteHostRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
    }
    if (privateRevisions.notificationChannels !== undefined) {
        kvReadItems.push({ physicalKey: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1, domain: notificationChannelCatalogRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
    }
    if (privateRevisions.connectedPresentation !== undefined) {
        kvReadItems.push({ physicalKey: CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1, domain: connectedPresentationRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
    }
    if (privateRevisions.connectedAcknowledgements !== undefined) {
        kvReadItems.push({ physicalKey: CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1, domain: connectedAcknowledgementsRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
    }
    for (const key of promptKeys) {
        kvReadItems.push({ physicalKey: buildPromptLibraryPhysicalKeyV1(key), domain: promptLibraryRowDomain as ReservedAccountScopedKvRowDomain<unknown> });
    }

    const kvRows = await readReservedAccountScopedKvRowsWithModeInTx(input.tx, {
        accountId: input.accountId,
        mode,
        items: kvReadItems,
    });
    const transfer = kvRows.get(PROFILE_TRANSFER_ACCOUNT_KV_KEY)! as ReservedAccountScopedKvRowReadResult<ProfileTransferContentV1>;
    if (transfer.status !== "present" && transfer.status !== "deleted" && transfer.status !== "absent") {
        return { status: "storage_unavailable" };
    }
    if ((transfer.status === "absent" ? "absent" : transfer.revision) !== mutation.expectedProfileTransferRevision) {
        return { status: "conflict" };
    }
    const snapshot = await input.tx.accountSettingsSnapshot.findUnique({
        where: { accountId_version: { accountId: input.accountId, version: input.version } },
    });
    if (!snapshot) return { status: "not_found" };
    const where = { accountId: input.accountId, version: input.version,
        encryptionMode: snapshot.encryptionMode, settingsDbValue: snapshot.settingsDbValue, settingsDbValueBytes: snapshot.settingsDbValueBytes };

    const toPrivateHistoryRow = (row: ReservedAccountScopedKvRowReadResult<unknown>) =>
        row.status === "present"
            ? { status: "present" as const, revision: row.revision, content: row.envelope as Readonly<{ t: "plain"; v: unknown }> | Readonly<{ t: "encrypted"; c: string }> }
            : row;
    type PrivateHistoryRow = Readonly<{ status: string; revision?: number;
        content?: Readonly<{ t: "plain"; v: unknown }> | Readonly<{ t: "encrypted"; c: string }> }>;
    const admitPrivateRow = (root: string, expectedRevision: number, row: PrivateHistoryRow,
        admitsContent: (content: unknown) => boolean): AccountSettingsV2HistoryMutationResponse | null => {
        if (!operation.removedRoots.includes(root) || row.status === "absent" || row.status === "invalid-stored-content") {
            return { status: "invalid_content" };
        }
        if (row.status !== "present" && row.status !== "deleted") return { status: "storage_unavailable" };
        if (row.revision !== expectedRevision) return { status: "conflict" };
        if (row.status === "present" && (!row.content || !admitsContent(row.content))) {
            return { status: "invalid_content" };
        }
        privateRoots.add(root);
        return null;
    };
    if (privateRevisions.providerConnections !== undefined) {
        const refusal = admitPrivateRow("providerSettingsV1", privateRevisions.providerConnections,
            toPrivateHistoryRow(kvRows.get(PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1)!), content =>
                parseProviderConnectionsMigrationContentV1(content) !== null);
        if (refusal) return refusal;
    }
    if (privateRevisions.mcp !== undefined) {
        const refusal = admitPrivateRow("mcpServersSettingsV1", privateRevisions.mcp,
            toPrivateHistoryRow(kvRows.get(MCP_SERVER_CATALOG_ACCOUNT_KEY_V1)!), content =>
                parseMcpServerCatalogMigrationContentV1(content) !== null);
        if (refusal) return refusal;
    }
    if (privateRevisions.acp !== undefined) {
        const refusal = admitPrivateRow("acpCatalogSettingsV1", privateRevisions.acp,
            toPrivateHistoryRow(kvRows.get(ACP_CATALOG_ACCOUNT_ROW_KEY_V1)!), content =>
                parseAcpCatalogMigrationContentV1(content) !== null);
        if (refusal) return refusal;
    }
    for (const key of ["configurations", "purposes"] as const) {
        const expectedRevision = key === "configurations" ? privateRevisions.connectedConfigurations : privateRevisions.connectedPurposes;
        if (expectedRevision === undefined) continue;
        const root = CONNECTED_ACCOUNT_CATALOG_RETAINED_ROOTS_V1[key];
        const row = toPrivateHistoryRow(kvRows.get(key === "configurations" ? configurationsPhysicalKey : purposesPhysicalKey)!);
        const refusal = admitPrivateRow(root, expectedRevision, row, content =>
            parseConnectedAccountCatalogMigrationContentV1(content, key) !== null);
        if (refusal) return refusal;
        CONNECTED_ACCOUNT_CATALOG_TRANSFERRED_ROOTS_V1[key].forEach(sourceRoot => privateRoots.add(sourceRoot));
    }
    if (privateRevisions.remoteHosts !== undefined) {
        if (!operation.removedRoots.includes('remoteHostsV1')) return { status: 'invalid_content' };
        const row = kvRows.get(REMOTE_HOST_ACCOUNT_KV_KEY_V1)! as ReservedAccountScopedKvRowReadResult<StoredRemoteHostCatalogContentV1>;
        if (row.status === 'absent' || row.status === 'invalid-stored-content') return { status: 'invalid_content' };
        if (row.status !== 'present' && row.status !== 'deleted') return { status: 'storage_unavailable' };
        if (row.revision !== privateRevisions.remoteHosts) return { status: 'conflict' };
        if (row.status === 'present' && row.envelope.t === 'plain' && openRemoteHostCatalogContentV1({
            content: row.envelope, mode: 'plain', material: null,
        }).status !== 'ready') return { status: 'invalid_content' };
        privateRoots.add('remoteHostsV1');
    }
    if (privateRevisions.notificationChannels !== undefined) {
        if (!operation.removedRoots.includes('notificationChannelsV1')) return { status: 'invalid_content' };
        const row = kvRows.get(NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1)!;
        if (row.status === 'absent' || row.status === 'invalid-stored-content') return { status: 'invalid_content' };
        if (row.status !== 'present' && row.status !== 'deleted') return { status: 'storage_unavailable' };
        if (row.revision !== privateRevisions.notificationChannels) return { status: 'conflict' };
        if (row.status === 'present' && notificationChannelCatalogRowDomain.parseMigrationStoredEnvelope(row.envelope) === null) {
            return { status: 'invalid_content' };
        }
        privateRoots.add('notificationChannelsV1');
    }
    if (privateRevisions.connectedPresentation !== undefined) {
        if (CONNECTED_PRESENTATION_SOURCE_ROOTS_V1.some(root => !operation.removedRoots.includes(root))) return { status: 'invalid_content' };
        const row = kvRows.get(CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1)! as ReservedAccountScopedKvRowReadResult<StoredConnectedPresentationContentV1>;
        if (row.status === 'absent' || row.status === 'invalid-stored-content') return { status: 'invalid_content' };
        if (row.status !== 'present' && row.status !== 'deleted') return { status: 'storage_unavailable' };
        if (row.revision !== privateRevisions.connectedPresentation) return { status: 'conflict' };
        if (row.status === 'present' && row.envelope.t === 'plain' && openConnectedPresentationContentV1({
            content: row.envelope, mode: 'plain', material: null,
        }).status !== 'opened') return { status: 'invalid_content' };
        CONNECTED_PRESENTATION_SOURCE_ROOTS_V1.forEach(root => privateRoots.add(root));
    }
    if (privateRevisions.connectedAcknowledgements !== undefined) {
        if (CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1.some(root => !operation.removedRoots.includes(root))) return { status: 'invalid_content' };
        const row = kvRows.get(CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1)! as ReservedAccountScopedKvRowReadResult<StoredConnectedAcknowledgementsContentV1>;
        if (row.status === 'absent' || row.status === 'invalid-stored-content') return { status: 'invalid_content' };
        if (row.status !== 'present' && row.status !== 'deleted') return { status: 'storage_unavailable' };
        if (row.revision !== privateRevisions.connectedAcknowledgements) return { status: 'conflict' };
        if (row.status === 'present' && row.envelope.t === 'plain' && openConnectedAcknowledgementsContentV1({
            content: row.envelope, mode: 'plain', material: null,
        }).status !== 'opened') return { status: 'invalid_content' };
        CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1.forEach(root => privateRoots.add(root));
    }
    if (operation.removedRoots.some(root => !profileRoots.has(root) && !promptRoots.has(root) && !guidanceRoots.has(root) && !privateRoots.has(root))
        || (claimsProfiles && (claimedProfileRoots.length !== profileRoots.size
            || new Set(claimedProfileRoots).size !== profileRoots.size))
        || (roleTransfers !== undefined && (claimedGuidanceRoots.length !== guidanceRoots.size
            || new Set(claimedGuidanceRoots).size !== guidanceRoots.size))
        || (!claimsProfiles && operation.transferredProfileIds !== undefined)) return { status: "invalid_content" };
    const retainedRoleIds = new Set<string>();
    for (const receipt of roleTransfers ?? []) {
        if (retainedRoleIds.has(receipt.artifactId)) return { status: "invalid_content" };
        retainedRoleIds.add(receipt.artifactId);
    }
    if (retainedRoleIds.size > 0) {
        const artifactsById = new Map<string, Readonly<{
            id: string; accountId: string; headerVersion: number; bodyVersion: number; deletedAt: Date | null;
        }>>();
        for (const idChunk of portableQueryChunks({ values: [...retainedRoleIds], bindingsPerValue: 1 })) {
            const rows = await input.tx.artifact.findMany({
                where: { id: { in: [...idChunk] } },
                select: { id: true, accountId: true, headerVersion: true, bodyVersion: true, deletedAt: true },
            });
            for (const row of rows) artifactsById.set(row.id, row);
        }
        for (const receipt of roleTransfers ?? []) {
            const artifact = artifactsById.get(receipt.artifactId) ?? null;
            if (artifact && artifact.accountId !== input.accountId) return { status: "invalid_content" };
            if (!artifact || artifact.deletedAt !== null || artifact.headerVersion !== receipt.expectedRevision.headerVersion
                || artifact.bodyVersion !== receipt.expectedRevision.bodyVersion) return { status: "conflict" };
        }
    }
    for (const key of promptKeys) {
        const row = kvRows.get(buildPromptLibraryPhysicalKeyV1(key))! as ReservedAccountScopedKvRowReadResult<PromptLibraryContentV1>;
        if (row.status === "absent") return { status: "invalid_content" };
        if (row.status === "present" && row.envelope.t === "plain" && row.envelope.v.key !== key) return { status: "storage_unavailable" };
        if (row.status !== "present" && row.status !== "deleted") return { status: "storage_unavailable" };
    }
    let transferredProfileIds: readonly string[] | undefined;
    if (claimsProfiles) {
        if (transfer.status !== "present" || operation.transferredProfileIds === undefined) return { status: "invalid_content" };
        if (transfer.envelope.t === "plain") {
            if (transfer.envelope.v.phase !== "active") return { status: "invalid_content" };
            const actualIds = listTransferredProfileIdsV1(transfer.envelope.v);
            if (operation.transferredProfileIds.length !== actualIds.length
                || new Set(operation.transferredProfileIds).size !== actualIds.length
                || operation.transferredProfileIds.some(id => !actualIds.includes(id))) return { status: "invalid_content" };
            transferredProfileIds = actualIds;
        } else {
            // E2EE authority is opened by the captured Account client. Its
            // content-free claim is bound above to the exact sealed revision.
            transferredProfileIds = operation.transferredProfileIds;
        }
    }
    let current: AccountSettingsStoredContentEnvelope | null;
    try { current = accountSettingsSnapshotToContent(snapshot); }
    catch (error) {
        if (error instanceof PlainAccountSettingsStorageUnavailableError) return { status: "storage_unavailable" };
        throw error;
    }
    if (!sameStrictJsonValue(current, mutation.expectedContent)) return { status: "conflict" };
    const secretProof = await validateSavedSecretHistoryTransferProofsInTx(input.tx, {
        accountId: input.accountId, transfers: operation.savedSecretTransfers ?? [], recordedContent: current,
    });
    if (secretProof.status !== "ready") return { status: secretProof.status === "conflict" ? "conflict" : "invalid_content" };
    const next = mutation.operation.content;
    if (current?.t !== next?.t) return { status: "invalid_content" };
    if (current?.t === "plain" && next?.t === "plain") {
        const normalized = normalizeTransferredAccountSettingsHistoryV1(current.v, {
            activeTransferredRoots: operation.removedRoots,
            ...(transferredProfileIds === undefined ? {} : { activeTransferredProfileIds: transferredProfileIds }),
            activePromptLibraryKeys: promptKeys,
            savedSecretTransfers: operation.savedSecretTransfers,
            ...(roleTransfers === undefined ? {} : { legacyRoleArtifactTransfers: roleTransfers }),
        });
        if (normalized.status === "invalid" || !sameStrictJsonValue(normalized.raw, next.v)) return { status: "invalid_content" };
    }
    if (sameStrictJsonValue(current, next)) return { status: "unchanged" };
    // Opaque content cannot be compared semantically. A changed ciphertext still
    // needs an admitted destination domain; exact history CAS alone is not cleanup authority.
    if (current?.t === "encrypted" && !claimsProfiles && promptKeys.length === 0
        && (operation.savedSecretTransfers?.length ?? 0) === 0 && roleTransfers === undefined && privateRoots.size === 0) return { status: "invalid_content" };
    if (next?.t === "encrypted" && await readAccountScopedWritePolicyRejectionInTx(input.tx, input.accountId, fence, {
        kind: "account_settings", ciphertext: next.c,
    })) return { status: "conflict" };
    // Retained snapshots keep their recorded storage mode.
    const settingsDbValue = next?.t === "plain" ? storePlainAccountSettingsDbValue({ accountId: input.accountId, content: next })
        : next?.t === "encrypted" ? next.c : null;
    const updated = await input.tx.accountSettingsSnapshot.updateMany({ where, data: {
        ...encodeAccountSettingsSnapshotDbValue({ encryptionMode: snapshot.encryptionMode, settingsDbValue }), contentKind: resolveAccountSettingsSnapshotContentKind({ encryptionMode: snapshot.encryptionMode, settingsDbValue }),
    } });
    return { status: updated.count === 1 ? "applied" : "conflict" };
}

export async function recordAccountSettingsSnapshotsForWrite(params: Readonly<{
    tx: TransactionClient;
    previous: AccountSettingsSnapshotInput;
    next: AccountSettingsSnapshotInput;
    env?: NodeJS.ProcessEnv;
}>): Promise<void> {
    const limit = resolveAccountSettingsHistoryLimitFromEnv(params.env ?? process.env);
    if (limit === 0) {
        await params.tx.accountSettingsSnapshot.deleteMany({
            where: { accountId: params.next.accountId },
        });
        return;
    }

    await ensureAccountSettingsSnapshots(params.tx, [params.previous, params.next]);
    await pruneAccountSettingsSnapshots(params.tx, {
        accountId: params.next.accountId,
        limit,
    });
}

async function ensureAccountSettingsSnapshots(
    tx: TransactionClient,
    snapshots: readonly AccountSettingsSnapshotInput[],
): Promise<void> {
    if (snapshots.length === 0) return;
    const rows = snapshots.map((snapshot) => ({
        accountId: snapshot.accountId,
        version: snapshot.version,
        ...encodeAccountSettingsSnapshotDbValue(snapshot),
        encryptionMode: snapshot.encryptionMode,
        contentKind: resolveAccountSettingsSnapshotContentKind(snapshot),
    }));
    // Retained history may already have been normalized by its exact-content
    // CAS. Recording a Settings write must never replace that existing row.
    if (getDbProviderFromEnv(process.env, "postgres") === "sqlite") {
        // SQLite's Prisma delegate does not support createMany.skipDuplicates; batch all rows into one INSERT.
        const { sql } = storageSql();
        const tuples = rows.map((data) =>
            sql.sql`(${randomUUID()}, ${data.accountId}, ${data.version}, ${data.settingsDbValue}, ${data.settingsDbValueBytes}, ${data.encryptionMode}, ${data.contentKind})`,
        );
        await tx.$executeRaw(sql.sql`
            INSERT INTO "AccountSettingsSnapshot"
                ("id", "accountId", "version", "settingsDbValue", "settingsDbValueBytes", "encryptionMode", "contentKind")
            VALUES ${sql.join(tuples)}
            ON CONFLICT ("accountId", "version") DO NOTHING
        `);
        return;
    }
    await tx.accountSettingsSnapshot.createMany({
        data: rows,
        skipDuplicates: true,
    });
}

type SnapshotLengthRow = Readonly<{
    id: string;
    version: number;
    createdAt: Date | bigint | number | string;
    encryptionMode: string;
    settingsDbValue: string | null;
    legacyTextLength: number | bigint | null;
    ciphertextLength: number | bigint | null;
}>;

function readSnapshotLengthsInTx(tx: TransactionClient, accountId: string): Promise<SnapshotLengthRow[]> {
    const { sql, identifier: name, bytes, textBytes } = storageSql();
    const text = name("settingsDbValue");
    const ciphertext = name("settingsDbValueBytes");
    return tx.$queryRaw<SnapshotLengthRow[]>(sql.sql`
        SELECT ${name("id")}, ${name("version")}, ${name("createdAt")}, ${name("encryptionMode")},
            CASE WHEN ${ciphertext} IS NULL THEN NULL ELSE ${text} END AS ${name("settingsDbValue")},
            CASE WHEN ${ciphertext} IS NULL THEN ${textBytes("settingsDbValue")} ELSE NULL END AS ${name("legacyTextLength")},
            ${bytes("settingsDbValueBytes")} AS ${name("ciphertextLength")}
        FROM ${name("AccountSettingsSnapshot")}
        WHERE ${name("accountId")} = ${accountId}
        ORDER BY ${name("version")} DESC, ${name("createdAt")} DESC
    `);
}

function readSnapshotLength(row: SnapshotLengthRow): number {
    return readStoredTextByteLength(row.settingsDbValue, row.legacyTextLength, row.ciphertextLength);
}

export async function listAccountSettingsSnapshotMetadataInTx(tx: TransactionClient, accountId: string) {
    return (await readSnapshotLengthsInTx(tx, accountId)).map(row => {
        let byteLength = 0;
        const contentKind = classifyAccountSettingsSnapshotContent(row.encryptionMode, () => {
            byteLength = readSnapshotLength(row);
            return byteLength > 0;
        });
        return { version: Number(row.version), createdAt: new Date(storedDateTimestamp(row.createdAt)).toISOString(), contentKind, byteLength };
    });
}

async function pruneAccountSettingsSnapshots(
    tx: TransactionClient,
    params: Readonly<{ accountId: string; limit: number }>,
): Promise<void> {
    const snapshots = await readSnapshotLengthsInTx(tx, params.accountId);
    const stale: string[] = [];
    let retainedCount = 0;
    let retainedBytes = 0;
    let pruningOlderSnapshots = false;
    for (const snapshot of snapshots) {
        const snapshotBytes = readSnapshotLength(snapshot);
        if (
            // Snapshots are newest first: once one cannot stay, retaining an older
            // row would create a hole instead of one contiguous newest suffix.
            pruningOlderSnapshots
            || retainedCount >= params.limit
            || retainedBytes + snapshotBytes > ACCOUNT_SETTINGS_HISTORY_MAX_AGGREGATE_BYTES
        ) {
            stale.push(snapshot.id);
            pruningOlderSnapshots = true;
            continue;
        }
        retainedCount += 1;
        retainedBytes += snapshotBytes;
    }
    if (stale.length === 0) return;

    for (const staleChunk of portableQueryChunks({ values: stale, bindingsPerValue: 1 })) {
        await tx.accountSettingsSnapshot.deleteMany({
            where: {
                id: { in: [...staleChunk] },
            },
        });
    }
}
