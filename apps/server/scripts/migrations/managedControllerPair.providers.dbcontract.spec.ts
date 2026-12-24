import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applySqliteMigrations } from "../prismaMigrations";
import { createDbMaintenanceClient } from "../../sources/storage/prisma";

type Provider = "sqlite" | "postgres" | "mysql";
type Row = Record<string, unknown>;
type Database = Readonly<{
    execute: (sql: string) => Promise<unknown>;
    query: (sql: string) => Promise<Row[]>;
}>;

const serverRoot = join(import.meta.dirname, "../..");

function providerRoot(provider: Provider): string {
    return join(serverRoot, "prisma", ...(provider === "postgres" ? [] : [provider]));
}

async function proveControllerPair(provider: Provider, db: Database): Promise<void> {
    const q = (name: string) => provider === "mysql" ? `\`${name}\`` : `"${name}"`;
    const now = provider === "mysql" ? "CURRENT_TIMESTAMP(3)" : "CURRENT_TIMESTAMP";
    const json = (value: unknown) => {
        const text = JSON.stringify(value).replaceAll("'", "''");
        return `'${provider === "mysql" ? text.replaceAll("\\", "\\\\") : text}'`;
    };
    const insert = (table: string, fields: Record<string, string>) => db.execute(
        `INSERT INTO ${q(table)} (${Object.keys(fields).map(q)}) VALUES (${Object.values(fields)})`,
    );
    await insert("Account", { id: "'owner'", publicKey: "'owner-key'", updatedAt: now });
    await insert("Machine", { id: "'enrolled'", accountId: "'owner'", metadata: "'retained-metadata'", updatedAt: now });
    for (const id of ["paid", "local", "team", "cleanup-unknown"]) {
        await insert("ManagedMachine", {
            id: `'${id}'`, homeId: "'home'", custodianAccountId: "'owner'",
            controllerMachineId: "'controller'", controllerInstallationId: "'installation'",
            admittedActionRequestId: `'${id}'`, admittedInput: json({ retained: [true, null, { unknown: 3 }] }),
            presetId: "'preset'", presetRevision: "7", launch: json({ provider: "fixture" }),
            reviewedFacts: json({ nativeScope: { team: "native-team", project: "native-project" } }),
            machineSetup: json({ state: "failed", operation: { operationId: "setup" }, unknown: [null, true] }),
            allocation: "'may-exist'", creationState: "'active'",
            resource: json({ nativeId: id, scope: { project: "native-project" } }),
            nativeOperationRef: json({ operationId: `allocate-${id}` }), recovery: json({ kind: "inspect" }),
            bootstrapCredentialRef: json({ resourceId: "credential-reference" }),
            enrolledMachineId: id === "paid" ? "'enrolled'" : "NULL",
            desired: "'stop'", desiredWhen: "'idle'", desiredAfterMs: "1234", intentRevision: "8",
            archivedAt: id === "cleanup-unknown" ? now : "NULL",
            retention: json({ kind: "until-delete" }), wakeOnAcceptedMessage: provider === "postgres" ? "true" : "1",
            observation: json({ powerState: "unknown", unknown: false }),
            cleanup: json({ status: "unknown", pendingNativeId: id }), updatedAt: now,
        });
    }
    await insert("Session", {
        id: "'birth-session'", tag: "'birth'", accountId: "'owner'", metadata: "'{}'",
        managedCreationId: "'paid'", updatedAt: now,
    });
    await insert("AutomationRun", {
        id: "'birth-run'", accountId: "'owner'", managedCreationId: "'paid'",
        originKind: "'direct'", causeKind: "NULL", workflowAcceptedSnapshotEnvelope: "'retained-envelope'",
        workflowCustodyState: "'settled'", scheduledAt: now, dueAt: now, updatedAt: now,
    });
    const managedRows = () => db.query(`SELECT * FROM ${q("ManagedMachine")} ORDER BY ${q("id")}`);
    const before = await managedRows();
    const machinesBefore = await db.query(`SELECT * FROM ${q("Machine")}`);
    for (const table of ["Session", "AutomationRun"]) {
        expect(await db.query(`SELECT ${q("managedCreationId")} FROM ${q(table)}`)).toEqual([{ managedCreationId: "paid" }]);
    }
    await db.execute(`UPDATE ${q("ManagedMachine")} SET ${q("controllerMachineId")}=NULL, ${q("controllerInstallationId")}=NULL WHERE ${q("id")}='paid'`);
    const afterClear = await managedRows();
    expect(afterClear).toEqual(before.map((row) => row.id === "paid"
        ? { ...row, controllerMachineId: null, controllerInstallationId: null } : row));
    for (const [column, value] of [["controllerMachineId", "'partial'"], ["controllerInstallationId", "'partial'"]] as const) {
        await expect(db.execute(`UPDATE ${q("ManagedMachine")} SET ${q(column)}=${value} WHERE ${q("id")}='paid'`)).rejects.toThrow();
    }
    await expect(db.execute(`UPDATE ${q("ManagedMachine")} SET ${q("controllerInstallationId")}=NULL WHERE ${q("id")}='local'`)).rejects.toThrow();
    await db.execute(`UPDATE ${q("ManagedMachine")} SET ${q("controllerMachineId")}='new-controller', ${q("controllerInstallationId")}='new-installation' WHERE ${q("id")}='paid'`);
    expect(await db.query(`SELECT * FROM ${q("Machine")}`)).toEqual(machinesBefore);
    expect((await managedRows()).find((row) => row.id === "paid")).toEqual({
        ...before.find((row) => row.id === "paid"), controllerMachineId: "new-controller", controllerInstallationId: "new-installation",
    });
}

describe("Managed Machine nullable controller pair", () => {
    it("enforces controller pairing without disturbing native custody on SQLite", async () => {
        const stage = await mkdtemp(join(tmpdir(), "happier-managed-controller-sqlite-"));
        const path = join(stage, "upgrade.sqlite");
        const sqlite = new DatabaseSync(path);
        const db: Database = { execute: async (sql) => sqlite.exec(sql), query: async (sql) => sqlite.prepare(sql).all() };
        try {
            await applySqliteMigrations({ databasePath: path, migrationsDir: join(providerRoot("sqlite"), "migrations") });
            sqlite.exec("PRAGMA foreign_keys=ON");
            await proveControllerPair("sqlite", db);
            expect(sqlite.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
            expect(sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        } finally {
            sqlite.close();
            await rm(stage, { recursive: true, force: true });
        }
    }, 120_000);

    for (const provider of ["postgres", "mysql"] as const) {
        const url = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID && process.env.HAPPIER_DB_PROVIDER === provider
            ? process.env.DATABASE_URL : undefined;
        (url ? it : it.skip)(`enforces controller pairing without disturbing native custody on ${provider}`, async () => {
            const client = await createDbMaintenanceClient(provider, url);
            try {
                await proveControllerPair(provider, { execute: (sql) => client.$executeRawUnsafe(sql), query: (sql) => client.$queryRawUnsafe<Row[]>(sql) });
            } finally {
                await client.$disconnect();
            }
        }, 120_000);
    }
});
