import { HOME_READABLE_ITEM_RECIPIENTS_V1 } from "@happier-dev/protocol/teams/itemShareRecordV1";
import { randomBytes } from "node:crypto";
import type { VerifiedOtherResourceRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import {
    parsePrivateLabelStoredV1,
    projectPrivateLabelForRecipientV1,
    serializePrivateLabelStoredV1,
    validatePrivateLabelStoredForModeV1,
    type PrivateLabelReadV1,
    type PrivateLabelStoredV1,
} from "@happier-dev/protocol";
import { sealSavedSecretResourceRecipientEnvelopesV1 } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { AccountRecipientKeyUnavailableError } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { matchesPrivateLabelContentModeV1 } from "@happier-dev/protocol/crypto/privateLabelSchemaV1";
import { sealPrivateLabelV1 } from "@happier-dev/protocol/crypto/privateLabelV1";
import { decodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { type AccountEncryptionMigratePrivateLabelsDirectiveV1,
    type AccountEncryptionMigratePrivateLabelSourceV1,
    type AccountEncryptionMigratePrivateLabelInventoryV1 } from "@happier-dev/protocol/account/encryptionMigrate";
import { isDeepStrictEqual } from "node:util";

import {
    readPrivateLabelRecipientEnvelopeCensusInTx,
    readRequiredResourceRecipientEnvelopeRejectionV1,
    readSavedSecretAudienceRecipientAccountsInTx,
    readTargetOwnerRecipientEnvelopeRejectionV1,
    type ResourceRecipientEnvelopeRow,
} from "@/app/encryption/savedSecretRecipientEnvelopeCensus";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from "@/app/encryption/accountEncryptionMode";

/** The persisted Account mode, rather than a caller's claimed mode, admits a label. */
export type AccountPrivateLabelModeV1 = "plain" | "e2ee";

export type AccountPrivateLabelReadResultV1 =
    | Readonly<{ kind: "available"; stored: PrivateLabelStoredV1; legacyPlaintext?: true }>
    | Readonly<{ kind: "invalid_stored_content" }>
    | Readonly<{ kind: "mode_mismatch" }>;

/** Raw historic labels remain readable until their next normal save. Current envelopes still follow persisted Account mode. */
export function readAccountPrivateLabelStoredV1(params: Readonly<{
    serialized: string;
    mode: AccountPrivateLabelModeV1;
}>): AccountPrivateLabelReadResultV1 {
    const parsed = parsePrivateLabelStoredV1(params.serialized, { allowLegacyPlaintext: true });
    if (parsed.kind === "invalid") return { kind: "invalid_stored_content" };
    if (parsed.kind === "legacy_plain") return { kind: "available", stored: parsed.stored, legacyPlaintext: true };
    if (!matchesPrivateLabelContentModeV1(params.mode, parsed.stored.content)) return { kind: "mode_mismatch" };
    return { kind: "available", stored: parsed.stored };
}

/** Project at most one envelope after the persisted owner mode has been checked. */
export function projectAccountPrivateLabelForRecipientV1(params: Readonly<{
    serialized: string;
    mode: AccountPrivateLabelModeV1;
    recipientAccountId: string;
}>): Readonly<{ kind: "available"; label: PrivateLabelReadV1 }>
    | Exclude<AccountPrivateLabelReadResultV1, Readonly<{ kind: "available" }>> {
    const stored = readAccountPrivateLabelStoredV1(params);
    if (stored.kind !== "available") return stored;
    return {
        kind: "available",
        label: projectPrivateLabelForRecipientV1({
            stored: stored.stored,
            ...(stored.legacyPlaintext === true ? { legacyPlaintext: true } : {}),
            recipientAccountId: params.recipientAccountId,
        }),
    };
}

export type AccountPrivateLabelWriteAdmissionV1 =
    | Readonly<{ kind: "available"; stored: PrivateLabelStoredV1 }>
    | Readonly<{ kind: "invalid_stored_content" }>
    | Readonly<{ kind: "mode_mismatch" }>
    | Readonly<{ kind: "recipient_envelope_rejected" }>;

/**
 * A client may create ciphertext, but the Account owner decides both the
 * encryption mode and the one-current-recipient envelope it accepts.
 */
export async function admitAccountPrivateLabelWriteInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        mode: AccountPrivateLabelModeV1;
        stored: unknown;
    }>,
): Promise<AccountPrivateLabelWriteAdmissionV1> {
    const validated = validatePrivateLabelStoredForModeV1({ mode: params.mode, stored: params.stored });
    if (validated.kind !== "available") return validated;
    if (validated.stored.content.t === "plain") return validated;

    let envelopes: readonly ResourceRecipientEnvelopeRow[];
    try {
        envelopes = validated.stored.recipients.map((recipient) => ({
            accountId: recipient.accountId,
            encryptedDataKey: decodeBase64(recipient.envelope.encryptedDataKey, "base64"),
            recipientContentPublicKeyFingerprint: recipient.envelope.recipientContentPublicKeyFingerprint,
        }));
    } catch {
        return { kind: "recipient_envelope_rejected" };
    }
    const { recipientAccountIds, accountsById } = await readSavedSecretAudienceRecipientAccountsInTx(tx, {
        ownerAccountId: params.accountId,
    });
    const rejection = readRequiredResourceRecipientEnvelopeRejectionV1({
        expectedRecipientAccountIds: recipientAccountIds,
        envelopes,
        recipientsById: accountsById,
    });
    return rejection === null ? validated : { kind: "recipient_envelope_rejected" };
}

/** Mint the Home's own label from the current owner binding in the caller's write transaction. */
export async function sealGeneratedAccountPrivateLabelInTx(tx: Tx, params: Readonly<{
    accountId: string;
    mode: AccountPrivateLabelModeV1;
    binding: Parameters<typeof sealPrivateLabelV1>[0]["binding"];
    value: string;
}>): Promise<PrivateLabelStoredV1 | null> {
    const { accountId, mode, binding, value } = params;
    if (mode === "plain") return sealPrivateLabelV1({ mode, binding, value });
    const recipients = await readPrivateLabelRecipientEnvelopeCensusInTx(tx, { ownerAccountId: accountId, purpose: 'seal' });
    if (recipients.length === 0) return null;
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const random = (length: number) => new Uint8Array(randomBytes(length));
    const dataKey = random(32);
    try {
        const prepared = await sealSavedSecretResourceRecipientEnvelopesV1({
            recipients,
            resourceDataKey: dataKey,
            purpose: "private-label",
            randomBytes: random,
            homeId,
            actor: null,
            admits: HOME_READABLE_ITEM_RECIPIENTS_V1,
            freshKey: true,
        });
        if (prepared.length !== recipients.length) return null;
        return sealPrivateLabelV1({
            mode,
            binding,
            value,
            dataKey,
            recipients: prepared.map(recipient => ({
                accountId: recipient.recipientAccountId,
                envelope: {
                    encryptedDataKey: recipient.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
                },
            })),
            randomBytes: random,
        });
    } catch (error) {
        if (error instanceof AccountRecipientKeyUnavailableError) return null;
        throw error;
    } finally {
        dataKey.fill(0);
    }
}

export type AccountPrivateLabelMigrationResultV1 = Readonly<{
    status: "applied" | "migration_incomplete" | "invalid_content";
}>;

type AccountPrivateLabelMigrationSourceRowV1 = {
    [Entity in AccountEncryptionMigratePrivateLabelSourceV1["entity"]]:
        Omit<Extract<AccountEncryptionMigratePrivateLabelSourceV1, { entity: Entity }>, "label">
        & Readonly<{ serialized: string }>;
}[AccountEncryptionMigratePrivateLabelSourceV1["entity"]];

function accountPrivateLabelMigrationIdentity(
    value: Readonly<{ entity: string; field: string; id: string }>,
): string {
    return `${value.entity}:${value.field}:${value.id}`;
}

/** Inventory and mutation consume the same complete local Home census. */
async function readAccountPrivateLabelMigrationRowsInTx(
    tx: Tx,
    accountId: string,
): Promise<readonly AccountPrivateLabelMigrationSourceRowV1[]> {
    const apiTokens = await tx.accountApiToken.findMany({
        where: { accountId },
        select: { id: true, label: true },
    });
    const homes = await tx.accountHomeDirectoryEntry.findMany({
        where: { accountId },
        select: { homeServerIdentityId: true, label: true },
    });
    const personalPools = await tx.machinePool.findMany({
        where: { accountId, teamId: null },
        select: { id: true, name: true, description: true },
    });
    const poolRows = personalPools.flatMap((pool): AccountPrivateLabelMigrationSourceRowV1[] => {
        const rows: AccountPrivateLabelMigrationSourceRowV1[] = [];
        {
            rows.push({
                entity: "machine_pool",
                field: "name",
                id: pool.id,
                serialized: pool.name,
            });
        }
        if (pool.description !== null) {
            rows.push({
                entity: "machine_pool",
                field: "description",
                id: pool.id,
                serialized: pool.description,
            });
        }
        return rows;
    });
    return [
        ...apiTokens.map((row) => ({
            entity: "account_api_token" as const,
            field: "label" as const,
            id: row.id,
            serialized: row.label,
        })),
        // A bootstrap Home can exist before the person has Account key material.
        // Its empty column is the explicit absent-label representation, not text.
        ...homes
            .filter((row) => row.label !== "")
            .map((row) => ({
                entity: "account_directory_home" as const,
                field: "label" as const,
                id: row.homeServerIdentityId,
                serialized: row.label,
            })),
        ...poolRows,
    ];
}

export async function readAccountPrivateLabelMigrationInventoryInTx(
    tx: Tx,
    accountId: string,
): Promise<Readonly<{ kind: "available"; inventory: AccountEncryptionMigratePrivateLabelInventoryV1 }>
    | Readonly<{ kind: "encryption_unavailable" }>> {
    const account = await tx.account.findUnique({ where: { id: accountId }, select: { encryptionMode: true } });
    const mode = account && resolveEffectiveAccountEncryptionModeFromAccountRow(account);
    if (!mode || mode.status !== "ready") return { kind: "encryption_unavailable" };
    const items: AccountEncryptionMigratePrivateLabelSourceV1[] = [];
    for (const { serialized, ...identity } of await readAccountPrivateLabelMigrationRowsInTx(tx, accountId)) {
        const projection = projectAccountPrivateLabelForRecipientV1({
            serialized, mode: mode.mode, recipientAccountId: accountId,
        });
        if (projection.kind !== "available") return { kind: "encryption_unavailable" };
        items.push({ ...identity, label: projection.label });
    }
    return { kind: "available", inventory: { items } };
}

/**
 * Rewrites the census inside the incumbent Account mode transaction, binding
 * source projections and accepting E2EE only for the verified target key.
 */
export async function migrateAccountPrivateLabelsForModeInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        fromMode: AccountPrivateLabelModeV1;
        toMode: AccountPrivateLabelModeV1;
        ownerContentPublicKeyFingerprint: string | null;
        targetRecipient?: VerifiedOtherResourceRecipientV1;
        directive: AccountEncryptionMigratePrivateLabelsDirectiveV1 | undefined;
    }>,
): Promise<AccountPrivateLabelMigrationResultV1> {
    const sourceRows = await readAccountPrivateLabelMigrationRowsInTx(tx, input.accountId);
    const itemsByIdentity = new Map<string, AccountEncryptionMigratePrivateLabelsDirectiveV1["items"][number]>();
    for (const item of input.directive?.items ?? []) {
        const identity = accountPrivateLabelMigrationIdentity(item);
        if (itemsByIdentity.has(identity)) return { status: "migration_incomplete" };
        itemsByIdentity.set(identity, item);
    }
    if (
        itemsByIdentity.size !== sourceRows.length
        || sourceRows.some((row) => !itemsByIdentity.has(accountPrivateLabelMigrationIdentity(row)))
    ) {
        return { status: "migration_incomplete" };
    }

    const rewrites: Array<Readonly<{
        entity: AccountPrivateLabelMigrationSourceRowV1["entity"];
        field: AccountPrivateLabelMigrationSourceRowV1["field"];
        id: string;
        sourceSerialized: string;
        targetSerialized: string;
    }>> = [];
    for (const row of sourceRows) {
        const item = itemsByIdentity.get(accountPrivateLabelMigrationIdentity(row));
        if (!item) return { status: "migration_incomplete" };
        const source = readAccountPrivateLabelStoredV1({
            serialized: row.serialized,
            mode: input.fromMode,
        });
        if (source.kind !== "available") return { status: "invalid_content" };
        const expectedLabel = projectPrivateLabelForRecipientV1({
            stored: source.stored,
            ...(source.legacyPlaintext === true ? { legacyPlaintext: true } : {}),
            recipientAccountId: input.accountId,
        });
        if (!isDeepStrictEqual(expectedLabel, item.expectedLabel)) {
            return { status: "migration_incomplete" };
        }
        const target = validatePrivateLabelStoredForModeV1({
            mode: input.toMode,
            stored: item.label,
        });
        if (target.kind !== "available") return { status: "invalid_content" };
        if (target.stored.content.t === "encrypted") {
            let targetEnvelopes: readonly ResourceRecipientEnvelopeRow[];
            try {
                targetEnvelopes = target.stored.recipients.map((recipient) => ({
                    accountId: recipient.accountId,
                    encryptedDataKey: decodeBase64(
                        recipient.envelope.encryptedDataKey,
                        "base64",
                    ),
                    recipientContentPublicKeyFingerprint:
                        recipient.envelope.recipientContentPublicKeyFingerprint,
                }));
            } catch {
                return { status: "invalid_content" };
            }
            if (
                input.ownerContentPublicKeyFingerprint === null
                || readTargetOwnerRecipientEnvelopeRejectionV1({
                    ownerAccountId: input.accountId,
                    ownerContentPublicKeyFingerprint:
                        input.ownerContentPublicKeyFingerprint,
                    targetRecipient: input.targetRecipient,
                    envelopes: targetEnvelopes,
                }) !== null
            ) return { status: "invalid_content" };
        }
        rewrites.push({
            entity: row.entity,
            field: row.field,
            id: row.id,
            sourceSerialized: row.serialized,
            targetSerialized: serializePrivateLabelStoredV1(target.stored),
        });
    }

    const apiTokenRewrites: Array<typeof rewrites[number]> = [];
    const directoryHomeRewrites: Array<typeof rewrites[number]> = [];
    const poolNameRewrites: Array<typeof rewrites[number]> = [];
    const poolDescriptionRewrites: Array<typeof rewrites[number]> = [];
    for (const rewrite of rewrites) {
        if (rewrite.entity === "account_api_token") apiTokenRewrites.push(rewrite);
        else if (rewrite.entity === "account_directory_home") directoryHomeRewrites.push(rewrite);
        else if (rewrite.field === "name") poolNameRewrites.push(rewrite);
        else poolDescriptionRewrites.push(rewrite);
    }

    const { sql, identifier } = storageSql();
    const updatedAt = new Date();
    const accountIdCol = identifier("accountId");

    if (apiTokenRewrites.length > 0) {
        const idCol = identifier("id");
        const labelCol = identifier("label");
        for (const chunk of portableQueryChunks({ values: apiTokenRewrites, bindingsPerValue: 4, fixedBindings: 1 })) {
            const cases = sql.join(chunk.map((r) => sql.sql`WHEN ${r.id} THEN ${r.targetSerialized}`), " ");
            const predicates = sql.join(chunk.map((r) => sql.sql`(${idCol} = ${r.id} AND ${labelCol} = ${r.sourceSerialized})`), " OR ");
            const updated = await tx.$executeRaw(sql.sql`
                UPDATE ${identifier("AccountApiToken")}
                SET ${labelCol} = CASE ${idCol} ${cases} ELSE ${labelCol} END
                WHERE ${accountIdCol} = ${input.accountId}
                    AND (${predicates})
            `);
            if (updated !== chunk.length) return { status: "migration_incomplete" };
        }
    }

    if (directoryHomeRewrites.length > 0) {
        const keyCol = identifier("homeServerIdentityId");
        const labelCol = identifier("label");
        for (const chunk of portableQueryChunks({ values: directoryHomeRewrites, bindingsPerValue: 4, fixedBindings: 2 })) {
            const cases = sql.join(chunk.map((r) => sql.sql`WHEN ${r.id} THEN ${r.targetSerialized}`), " ");
            const predicates = sql.join(chunk.map((r) => sql.sql`(${keyCol} = ${r.id} AND ${labelCol} = ${r.sourceSerialized})`), " OR ");
            const updated = await tx.$executeRaw(sql.sql`
                UPDATE ${identifier("AccountHomeDirectoryEntry")}
                SET ${labelCol} = CASE ${keyCol} ${cases} ELSE ${labelCol} END,
                    ${identifier("updatedAt")} = ${updatedAt}
                WHERE ${accountIdCol} = ${input.accountId}
                    AND (${predicates})
            `);
            if (updated !== chunk.length) return { status: "migration_incomplete" };
        }
    }

    for (const [columnName, bucket] of [["name", poolNameRewrites], ["description", poolDescriptionRewrites]] as const) {
        if (bucket.length === 0) continue;
        const idCol = identifier("id");
        const fieldCol = identifier(columnName);
        for (const chunk of portableQueryChunks({ values: bucket, bindingsPerValue: 4, fixedBindings: 2 })) {
            const cases = sql.join(chunk.map((r) => sql.sql`WHEN ${r.id} THEN ${r.targetSerialized}`), " ");
            const predicates = sql.join(chunk.map((r) => sql.sql`(${idCol} = ${r.id} AND ${fieldCol} = ${r.sourceSerialized})`), " OR ");
            const updated = await tx.$executeRaw(sql.sql`
                UPDATE ${identifier("MachinePool")}
                SET ${fieldCol} = CASE ${idCol} ${cases} ELSE ${fieldCol} END,
                    ${identifier("updatedAt")} = ${updatedAt}
                WHERE ${accountIdCol} = ${input.accountId}
                    AND ${identifier("teamId")} IS NULL
                    AND (${predicates})
            `);
            if (updated !== chunk.length) return { status: "migration_incomplete" };
        }
    }
    return { status: "applied" };
}
