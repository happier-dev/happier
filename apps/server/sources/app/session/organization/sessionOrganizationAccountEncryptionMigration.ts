import type { SessionOrganizationAccountEncryptionMigrationInventory } from '@happier-dev/protocol/sessions/organization/accountEncryptionMigrationInventory';
import type { AccountReleasedContentConversionRequestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import type { SessionOrganizationContentEnvelope } from '@happier-dev/protocol/sessions/organization/content';
import type { SessionOrganizationLabel } from '@happier-dev/protocol/sessions/organization/ordering';
import { SessionOrganizationAccountEncryptionMigrationInventorySchema } from '@happier-dev/protocol/sessions/organization/accountEncryptionMigrationInventory';

import type { ReadyAccountEncryptionTransitionFence } from "@/app/encryption/accountEncryptionTransition";
import { readAccountScopedTargetWritesRejectionInTx } from "@/app/encryption/accountScopedWritePolicy";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";

import { acquireSessionOrganizationMutationAdmissionInTx, bumpSessionOrganizationCheckpoint,
    markSessionOrganizationDisplayMigrationChanged } from "./changes";
import {
    areSessionOrganizationDisplayEnvelopesAllowedForAccount,
    parseSessionOrganizationDisplayEnvelope,
    readSessionOrganizationDisplayCiphertextWrites,
    serializeSessionOrganizationDisplayEnvelope,
} from "./contentEnvelope";

export type SessionOrganizationAccountEncryptionMigrationDisplayItem =
    Readonly<{
        expectedDisplay: SessionOrganizationContentEnvelope;
        display: SessionOrganizationContentEnvelope;
    }>;

export type SessionOrganizationAccountEncryptionMigrationDirective =
    | Readonly<{ action: "assert_empty" }>
    | Readonly<{
        action: "migrate";
        expectedVersion: number;
        sessionAppearances?: readonly (
            SessionOrganizationAccountEncryptionMigrationDisplayItem & Readonly<{ sessionId: string }>
        )[];
        folders: readonly (
            SessionOrganizationAccountEncryptionMigrationDisplayItem
            & Readonly<{ folderId: string }>
        )[];
        tags: readonly (
            SessionOrganizationAccountEncryptionMigrationDisplayItem
            & Readonly<{ tagId: string }>
        )[];
        labels: readonly (
            SessionOrganizationAccountEncryptionMigrationDisplayItem
            & Readonly<{
                labelKind: SessionOrganizationLabel["labelKind"];
                scopeKey: string;
            }>
        )[];
    }>;

export type SessionOrganizationAccountEncryptionMigrationResult =
    | Readonly<{ status: "applied" }>
    | Readonly<{ status: "not_empty" }>
    | Readonly<{ status: "migration_incomplete" }>
    | Readonly<{ status: "invalid_content" }>;

export type SessionOrganizationAccountEncryptionMigrationPostStateResult =
    | Readonly<{ status: "matched" }>
    | Readonly<{ status: "mismatch" }>;

export class SessionOrganizationAccountEncryptionMigrationConflictError
    extends Error {
    constructor(readonly check: string) {
        super(
            "Session Organization account-encryption migration lost its currentness precondition",
        );
        this.name =
            "SessionOrganizationAccountEncryptionMigrationConflictError";
    }
}

export class SessionOrganizationAccountEncryptionMigrationInvalidContentError
    extends Error {
    constructor() {
        super(
            "Session Organization migration inventory contains invalid display content",
        );
        this.name =
            "SessionOrganizationAccountEncryptionMigrationInvalidContentError";
    }
}

type DisplayRow = Readonly<{
    id: string;
    displayDbValue: string;
    updatedAt: Date;
}>;

type LabelDisplayRow = DisplayRow & Readonly<{
    labelKind: string;
    scopeKey: string;
}>;

type SessionOrganizationDisplayInventory = Readonly<{
    version: number;
    folders: readonly DisplayRow[];
    tags: readonly DisplayRow[];
    labels: readonly LabelDisplayRow[];
    sessionAppearances: readonly (DisplayRow & Readonly<{ sessionId: string }>)[];
}>;

async function loadDisplayInventory(
    tx: Tx,
    accountId: string,
): Promise<SessionOrganizationDisplayInventory> {
    const checkpoint = await tx.sessionOrganizationCheckpoint.findUnique({
        where: { accountId },
        select: { version: true },
    });
    const folders = await tx.sessionOrganizationFolder.findMany({
        where: { accountId, displayDbValue: { not: null } },
        select: {
            id: true,
            displayDbValue: true,
            updatedAt: true,
        },
    });
    const tags = await tx.sessionOrganizationTag.findMany({
        where: { accountId, displayDbValue: { not: null } },
        select: {
            id: true,
            displayDbValue: true,
            updatedAt: true,
        },
    });
    const labels = await tx.sessionOrganizationLabel.findMany({
        where: { accountId, displayDbValue: { not: null } },
        select: {
            id: true,
            labelKind: true,
            scopeKey: true,
            displayDbValue: true,
            updatedAt: true,
        },
    });
    const sessionAppearances = await tx.sessionAppearance.findMany({
        where: { accountId },
        select: { id: true, sessionId: true, displayDbValue: true, updatedAt: true },
    });
    return {
        version: checkpoint?.version ?? 0,
        sessionAppearances,
        folders: folders.filter(
            (row): row is DisplayRow => row.displayDbValue !== null,
        ),
        tags: tags.filter(
            (row): row is DisplayRow => row.displayDbValue !== null,
        ),
        labels: labels.filter(
            (row): row is LabelDisplayRow => row.displayDbValue !== null,
        ),
    };
}

function parseRequiredStoredDisplay(
    value: string,
): SessionOrganizationContentEnvelope {
    const parsed = parseSessionOrganizationDisplayEnvelope(value);
    if (parsed.status !== "ready" || parsed.display === null) {
        throw new SessionOrganizationAccountEncryptionMigrationInvalidContentError();
    }
    return parsed.display;
}

export async function readSessionOrganizationAccountEncryptionMigrationInventoryInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
    }>,
): Promise<SessionOrganizationAccountEncryptionMigrationInventory> {
    const inventory = await loadDisplayInventory(
        params.tx,
        params.accountId,
    );
    const parsed =
        SessionOrganizationAccountEncryptionMigrationInventorySchema.safeParse({
        version: inventory.version,
        folders: inventory.folders.map((row) => ({
            folderId: row.id,
            display: parseRequiredStoredDisplay(row.displayDbValue),
        })),
        tags: inventory.tags.map((row) => ({
            tagId: row.id,
            display: parseRequiredStoredDisplay(row.displayDbValue),
        })),
        labels: inventory.labels.map((row) => ({
            labelKind:
                row.labelKind as SessionOrganizationLabel["labelKind"],
            scopeKey: row.scopeKey,
            display: parseRequiredStoredDisplay(row.displayDbValue),
        })),
        ...(inventory.sessionAppearances.length ? {
            sessionAppearances: inventory.sessionAppearances.map(row => ({
                sessionId: row.sessionId,
                display: parseRequiredStoredDisplay(row.displayDbValue),
            })),
        } : {}),
    });
    if (!parsed.success) {
        throw new SessionOrganizationAccountEncryptionMigrationInvalidContentError();
    }
    return parsed.data;
}

function storedDisplayIsValid(value: string): boolean {
    const parsed = parseSessionOrganizationDisplayEnvelope(value);
    return parsed.status === "ready" && parsed.display !== null;
}

function serializeDirectiveDisplay(
    display: SessionOrganizationContentEnvelope,
): string | null {
    try {
        return serializeSessionOrganizationDisplayEnvelope(display);
    } catch {
        return null;
    }
}

function labelIdentity(labelKind: string, scopeKey: string): string {
    return `${labelKind}\u0000${scopeKey}`;
}

function hasDuplicateIdentities(
    values: readonly string[],
): boolean {
    return new Set(values).size !== values.length;
}

function directiveModesAreValid(
    toMode: "plain" | "e2ee",
    directive: Extract<
        SessionOrganizationAccountEncryptionMigrationDirective,
        { action: "migrate" }
    >,
): boolean {
    const sourceType = toMode === "plain" ? "encrypted" : "plain";
    const targetType = toMode === "plain" ? "plain" : "encrypted";
    return [
        ...directive.folders,
        ...directive.tags,
        ...directive.labels,
        ...(directive.sessionAppearances ?? []),
    ].every(
        (item) =>
            item.expectedDisplay.t === sourceType
            && item.display.t === targetType
            && serializeDirectiveDisplay(item.expectedDisplay) !== null
            && serializeDirectiveDisplay(item.display) !== null,
    );
}

function inventoryMatchesDirective(params: Readonly<{
    inventory: SessionOrganizationDisplayInventory;
    directive: Extract<
        SessionOrganizationAccountEncryptionMigrationDirective,
        { action: "migrate" }
    >;
    useTarget: boolean;
}>): boolean {
    const { inventory, directive, useTarget } = params;
    if (
        inventory.folders.length !== directive.folders.length
        || inventory.tags.length !== directive.tags.length
        || inventory.labels.length !== directive.labels.length
        || inventory.sessionAppearances.length !== (directive.sessionAppearances?.length ?? 0)
    ) {
        return false;
    }
    const folderById = new Map(inventory.folders.map((row) => [row.id, row]));
    const appearanceBySessionId = new Map(inventory.sessionAppearances.map(row => [row.sessionId, row]));
    const tagById = new Map(inventory.tags.map((row) => [row.id, row]));
    const labelByIdentity = new Map(
        inventory.labels.map((row) => [
            labelIdentity(row.labelKind, row.scopeKey),
            row,
        ]),
    );
    return (directive.sessionAppearances ?? []).every(item => {
        const row = appearanceBySessionId.get(item.sessionId);
        const expected = useTarget ? item.display : item.expectedDisplay;
        return row !== undefined && storedDisplayIsValid(row.displayDbValue)
            && row.displayDbValue === serializeDirectiveDisplay(expected);
    }) && directive.folders.every((item) => {
        const row = folderById.get(item.folderId);
        const expected = useTarget ? item.display : item.expectedDisplay;
        return row !== undefined
            && storedDisplayIsValid(row.displayDbValue)
            && row.displayDbValue === serializeDirectiveDisplay(expected);
    }) && directive.tags.every((item) => {
        const row = tagById.get(item.tagId);
        const expected = useTarget ? item.display : item.expectedDisplay;
        return row !== undefined
            && storedDisplayIsValid(row.displayDbValue)
            && row.displayDbValue === serializeDirectiveDisplay(expected);
    }) && directive.labels.every((item) => {
        const row = labelByIdentity.get(
            labelIdentity(item.labelKind, item.scopeKey),
        );
        const expected = useTarget ? item.display : item.expectedDisplay;
        return row !== undefined
            && storedDisplayIsValid(row.displayDbValue)
            && row.displayDbValue === serializeDirectiveDisplay(expected);
    });
}

function directiveHasUniqueIdentities(
    directive: Extract<
        SessionOrganizationAccountEncryptionMigrationDirective,
        { action: "migrate" }
    >,
): boolean {
    return !hasDuplicateIdentities((directive.sessionAppearances ?? []).map(item => item.sessionId)) && !hasDuplicateIdentities(
        directive.folders.map((item) => item.folderId),
    ) && !hasDuplicateIdentities(
        directive.tags.map((item) => item.tagId),
    ) && !hasDuplicateIdentities(
        directive.labels.map((item) =>
            labelIdentity(item.labelKind, item.scopeKey)),
    );
}

function inventoryContentIsValid(
    inventory: SessionOrganizationDisplayInventory,
): boolean {
    return [
        ...inventory.folders,
        ...inventory.tags,
        ...inventory.labels,
        ...inventory.sessionAppearances,
    ].every((row) => storedDisplayIsValid(row.displayDbValue));
}

async function batchUpdateDisplayDbValuesInTx(
    tx: Tx,
    params: Readonly<{
        tableName: "SessionOrganizationFolder" | "SessionOrganizationTag" | "SessionOrganizationLabel" | "SessionAppearance";
        keyColumn: "id" | "sessionId";
        accountId: string;
        updates: readonly Readonly<{
            key: string;
            expectedDisplayDbValue: string;
            nextDisplayDbValue: string;
            updatedAt: Date;
        }>[];
    }>,
): Promise<void> {
    if (params.updates.length === 0) return;
    if (params.updates.length === 1 || typeof (tx as Partial<Pick<Tx, "$executeRaw">>).$executeRaw !== "function") {
        for (const item of params.updates) {
            const where = {
                accountId: params.accountId,
                [params.keyColumn]: item.key,
                displayDbValue: item.expectedDisplayDbValue,
            };
            const data = {
                displayDbValue: item.nextDisplayDbValue,
                updatedAt: item.updatedAt,
            };
            const updated = params.tableName === "SessionOrganizationFolder"
                ? await tx.sessionOrganizationFolder.updateMany({ where, data })
                : params.tableName === "SessionOrganizationTag"
                    ? await tx.sessionOrganizationTag.updateMany({ where, data })
                    : params.tableName === "SessionOrganizationLabel"
                        ? await tx.sessionOrganizationLabel.updateMany({ where, data })
                        : await tx.sessionAppearance.updateMany({ where, data });
            if (updated.count !== 1) {
                throw new SessionOrganizationAccountEncryptionMigrationConflictError("session_organization.display-write");
            }
        }
        return;
    }
    const { sql, identifier } = storageSql();
    const table = identifier(params.tableName);
    const accountIdCol = identifier("accountId");
    const keyCol = identifier(params.keyColumn);
    const displayCol = identifier("displayDbValue");
    // Omitting updatedAt preserves each row's existing timestamp without mutating
    // Prisma's @updatedAt, matching the prior updateMany({ data: { updatedAt: row.updatedAt } }).
    for (const chunk of portableQueryChunks({ values: params.updates, bindingsPerValue: 4, fixedBindings: 2 })) {
        const cases = sql.join(
            chunk.map((item) => sql.sql`WHEN ${item.key} THEN ${item.nextDisplayDbValue}`),
            " ",
        );
        const predicates = sql.join(
            chunk.map((item) => sql.sql`(${keyCol} = ${item.key} AND ${displayCol} = ${item.expectedDisplayDbValue})`),
            " OR ",
        );
        const updated = await tx.$executeRaw(sql.sql`
            UPDATE ${table}
            SET ${displayCol} = CASE ${keyCol} ${cases} ELSE ${displayCol} END
            WHERE ${accountIdCol} = ${params.accountId}
                AND (${predicates})
        `);
        if (updated !== chunk.length) {
            throw new SessionOrganizationAccountEncryptionMigrationConflictError("session_organization.display-write");
        }
    }
}

export async function migrateSessionOrganizationAccountEncryptionInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        toMode: "plain" | "e2ee";
        directive:
        SessionOrganizationAccountEncryptionMigrationDirective;
        fence?: ReadyAccountEncryptionTransitionFence;
    }>,
): Promise<SessionOrganizationAccountEncryptionMigrationResult> {
    const inventory = await loadDisplayInventory(
        params.tx,
        params.accountId,
    );
    if (params.directive.action === "assert_empty") {
        return inventory.folders.length === 0
            && inventory.tags.length === 0
            && inventory.labels.length === 0
            && inventory.sessionAppearances.length === 0
            ? { status: "applied" }
            : { status: "not_empty" };
    }
    if (!directiveModesAreValid(params.toMode, params.directive)) {
        return { status: "invalid_content" };
    }
    if (!inventoryContentIsValid(inventory)) {
        return { status: "invalid_content" };
    }
    if (
        inventory.version !== params.directive.expectedVersion
        || !directiveHasUniqueIdentities(params.directive)
        || !inventoryMatchesDirective({
            inventory,
            directive: params.directive,
            useTarget: false,
        })
    ) {
        return { status: "migration_incomplete" };
    }

    const writes = readSessionOrganizationDisplayCiphertextWrites([
        ...params.directive.folders,
        ...params.directive.tags,
        ...params.directive.labels,
        ...(params.directive.sessionAppearances ?? []),
    ].map(item => item.display));
    if (await readAccountScopedTargetWritesRejectionInTx(params.tx, params.accountId, params.toMode, writes, params.fence)) {
        return { status: "invalid_content" };
    }

    const checkpoint = await params.tx.sessionOrganizationCheckpoint.updateMany({
        where: {
            accountId: params.accountId,
            version: params.directive.expectedVersion,
        },
        data: { version: params.directive.expectedVersion + 1 },
    });
    if (checkpoint.count !== 1) {
        throw new SessionOrganizationAccountEncryptionMigrationConflictError("session_organization.checkpoint-write");
    }

    const folderById = new Map(inventory.folders.map((row) => [row.id, row]));
    const tagById = new Map(inventory.tags.map((row) => [row.id, row]));
    const labelByIdentity = new Map(
        inventory.labels.map((row) => [
            labelIdentity(row.labelKind, row.scopeKey),
            row,
        ]),
    );
    const appearanceBySessionId = new Map(inventory.sessionAppearances.map(row => [row.sessionId, row]));

    await batchUpdateDisplayDbValuesInTx(params.tx, {
        tableName: "SessionOrganizationFolder",
        keyColumn: "id",
        accountId: params.accountId,
        updates: params.directive.folders.map((item) => {
            const row = folderById.get(item.folderId)!;
            return {
                key: item.folderId,
                expectedDisplayDbValue: row.displayDbValue,
                nextDisplayDbValue: serializeDirectiveDisplay(item.display)!,
                updatedAt: row.updatedAt,
            };
        }),
    });
    await batchUpdateDisplayDbValuesInTx(params.tx, {
        tableName: "SessionOrganizationTag",
        keyColumn: "id",
        accountId: params.accountId,
        updates: params.directive.tags.map((item) => {
            const row = tagById.get(item.tagId)!;
            return {
                key: item.tagId,
                expectedDisplayDbValue: row.displayDbValue,
                nextDisplayDbValue: serializeDirectiveDisplay(item.display)!,
                updatedAt: row.updatedAt,
            };
        }),
    });
    await batchUpdateDisplayDbValuesInTx(params.tx, {
        tableName: "SessionOrganizationLabel",
        keyColumn: "id",
        accountId: params.accountId,
        updates: params.directive.labels.map((item) => {
            const row = labelByIdentity.get(labelIdentity(item.labelKind, item.scopeKey))!;
            return {
                key: row.id,
                expectedDisplayDbValue: row.displayDbValue,
                nextDisplayDbValue: serializeDirectiveDisplay(item.display)!,
                updatedAt: row.updatedAt,
            };
        }),
    });
    await batchUpdateDisplayDbValuesInTx(params.tx, {
        tableName: "SessionAppearance",
        keyColumn: "sessionId",
        accountId: params.accountId,
        updates: (params.directive.sessionAppearances ?? []).map((item) => {
            const row = appearanceBySessionId.get(item.sessionId)!;
            return {
                key: item.sessionId,
                expectedDisplayDbValue: row.displayDbValue,
                nextDisplayDbValue: serializeDirectiveDisplay(item.display)!,
                updatedAt: row.updatedAt,
            };
        }),
    });

    await markSessionOrganizationDisplayMigrationChanged(params.tx, {
        accountId: params.accountId,
        folderIds: params.directive.folders.map((item) => item.folderId),
        tagIds: params.directive.tags.map((item) => item.tagId),
        scopeKeys: params.directive.labels.map((item) => item.scopeKey),
        sessionIds: (params.directive.sessionAppearances ?? []).map(item => item.sessionId),
    });
    return { status: "applied" };
}

/**
 * Store the owner's opened copies of display values an Account kept encrypted when 0.2 made it Plain.
 * A row that has moved on since the owner read it stays as it is.
 */
export async function convertReleasedSessionOrganizationToPlainInTx(tx: Tx, accountId: string,
    items: NonNullable<AccountReleasedContentConversionRequestV1["sessionOrganization"]>): Promise<"applied" | "account_not_plain"> {
    await acquireSessionOrganizationMutationAdmissionInTx(tx, accountId);
    const appearances = items.sessionAppearances ?? [];
    const displays = [...items.folders, ...items.tags, ...items.labels, ...appearances].map(item => item.display);
    if (displays.length === 0) return "applied";
    if (!await areSessionOrganizationDisplayEnvelopesAllowedForAccount({ tx, accountId, displays })) return "account_not_plain";
    const inventory = await loadDisplayInventory(tx, accountId);
    const pending = <Row extends DisplayRow, Item extends SessionOrganizationAccountEncryptionMigrationDisplayItem>(
        rows: readonly Row[], values: readonly Item[], rowKey: (row: Row) => string, itemKey: (item: Item) => string,
    ) => {
        const rowByKey = new Map(rows.map(row => [rowKey(row), row]));
        return values.flatMap(item => {
            const row = rowByKey.get(itemKey(item));
            if (!row) return [];
            const stored = parseSessionOrganizationDisplayEnvelope(row.displayDbValue);
            return stored.status === "ready" && stored.display?.t === "encrypted"
                && serializeDirectiveDisplay(stored.display) === serializeDirectiveDisplay(item.expectedDisplay)
                ? [{ row, display: item.display }] : [];
        });
    };
    const folders = pending(inventory.folders, items.folders, row => row.id, item => item.folderId);
    const tags = pending(inventory.tags, items.tags, row => row.id, item => item.tagId);
    const labels = pending(inventory.labels, items.labels, row => labelIdentity(row.labelKind, row.scopeKey),
        item => labelIdentity(item.labelKind, item.scopeKey));
    const sessionAppearances = pending(inventory.sessionAppearances, appearances, row => row.sessionId, item => item.sessionId);
    if (folders.length + tags.length + labels.length + sessionAppearances.length === 0) return "applied";
    for (const [tableName, values] of [
        ["SessionOrganizationFolder", folders], ["SessionOrganizationTag", tags],
        ["SessionOrganizationLabel", labels], ["SessionAppearance", sessionAppearances],
    ] as const) {
        await batchUpdateDisplayDbValuesInTx(tx, { tableName, keyColumn: "id", accountId, updates: values.map(({ row, display }) => ({
            key: row.id, expectedDisplayDbValue: row.displayDbValue,
            nextDisplayDbValue: serializeDirectiveDisplay(display)!, updatedAt: row.updatedAt,
        })) });
    }
    await bumpSessionOrganizationCheckpoint(tx, accountId);
    await markSessionOrganizationDisplayMigrationChanged(tx, { accountId,
        folderIds: folders.map(({ row }) => row.id), tagIds: tags.map(({ row }) => row.id),
        scopeKeys: labels.map(({ row }) => row.scopeKey), sessionIds: sessionAppearances.map(({ row }) => row.sessionId) });
    return "applied";
}

export async function matchSessionOrganizationAccountEncryptionMigrationPostStateInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        toMode: "plain" | "e2ee";
        directive:
        SessionOrganizationAccountEncryptionMigrationDirective;
    }>,
): Promise<SessionOrganizationAccountEncryptionMigrationPostStateResult> {
    const inventory = await loadDisplayInventory(
        params.tx,
        params.accountId,
    );
    if (params.directive.action === "assert_empty") {
        return inventory.folders.length === 0
            && inventory.tags.length === 0
            && inventory.labels.length === 0
            && inventory.sessionAppearances.length === 0
            ? { status: "matched" }
            : { status: "mismatch" };
    }
    if (
        !directiveModesAreValid(params.toMode, params.directive)
        || !inventoryContentIsValid(inventory)
        || !directiveHasUniqueIdentities(params.directive)
        || inventory.version !== params.directive.expectedVersion + 1
        || !inventoryMatchesDirective({
            inventory,
            directive: params.directive,
            useTarget: true,
        })
    ) {
        return { status: "mismatch" };
    }
    return { status: "matched" };
}
