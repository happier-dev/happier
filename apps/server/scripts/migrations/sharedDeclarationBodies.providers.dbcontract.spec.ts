import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "mariadb";
import { expect, it } from "vitest";

import { deployServerMigrations } from "../../sources/migrations/deployServerMigrations";
import { splitMigrationStatements } from "../../sources/migrations/missingMigrationReconciliation";
import { createDbMaintenanceClient } from "../../sources/storage/prismaClientConstruction";
import { runPrismaMigrateCli } from "../prismaMigrateCli";

const migration = "20261229030000_share_reserved_plugin_declaration_bodies";
const serverRoot = join(import.meta.dirname, "..", "..");

it("resumes the Home deployment after each interrupted declaration migration statement", async () => {
    const provider = process.env.HAPPIER_DB_PROVIDER;
    const templateUrl = process.env.DATABASE_URL;
    if ((provider !== "postgres" && provider !== "mysql") || !templateUrl || !process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) {
        throw new Error("Use the disposable database contract harness");
    }
    const postgres = provider === "postgres";
    const quote = (identifier: string) => postgres ? '"' + identifier + '"' : '`' + identifier + '`';
    const dialectRoot = join(serverRoot, "prisma", ...(postgres ? [] : ["mysql"]));
    const sql = await readFile(join(dialectRoot, "migrations", migration, "migration.sql"), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const statements = splitMigrationStatements(sql);
    expect(statements.length).toBeGreaterThan(0);

    const root = await mkdtemp(join(tmpdir(), "happier-resume-shared-declarations-"));
    const schemaPath = join(root, "schema.prisma");
    const migrationsDir = join(root, "migrations");
    const subsequent = join(migrationsDir, migration);
    const predecessor = join(migrationsDir, "20261228235800_predecessor");
    const usage = quote("AccountPluginDeclarationBody");
    const shared = quote("SharedPluginDeclarationBody");
    const account = quote("accountId");
    const plugin = quote("pluginId");
    const digest = quote("declarationDigest");
    const wideKey = postgres ? "TEXT" : "VARCHAR(256) CHARACTER SET ascii COLLATE ascii_bin";
    const json = (body: string) => postgres ? `'${body}'::jsonb` : `CAST('${body}' AS JSON)`;
    const admin = await createDbMaintenanceClient(provider, templateUrl);
    try {
        await mkdir(predecessor, { recursive: true });
        await copyFile(join(dialectRoot, "schema.prisma"), schemaPath);
        await copyFile(join(dialectRoot, "migrations", "migration_lock.toml"), join(migrationsDir, "migration_lock.toml"));
        await writeFile(join(predecessor, "migration.sql"), `CREATE TABLE ${usage} (
            ${account} VARCHAR(50) NOT NULL, ${plugin} ${wideKey} NOT NULL, ${digest} ${wideKey} NOT NULL,
            manifest ${postgres ? "JSONB" : "JSON"} NOT NULL, PRIMARY KEY (${account}, ${plugin}, ${digest})
        );`);

        // PostgreSQL runs the file in one transaction, so it stops before or after all of it.
        const cuts = postgres ? [0, statements.length] : Array.from({ length: statements.length + 1 }, (_, index) => index);
        for (const cut of cuts) {
            const scope = `shared_decl_${randomUUID().replaceAll("-", "")}`;
            const database = new URL(templateUrl);
            if (postgres) database.searchParams.set("schema", scope);
            else database.pathname = `/${scope}`;
            const databaseUrl = database.toString();
            const env = { ...process.env, DATABASE_URL: databaseUrl };
            const run = (args: string[]) => runPrismaMigrateCli({ serverRoot, schemaPath, args, env, quiet: true });
            await admin.$executeRawUnsafe(`CREATE ${postgres ? "SCHEMA" : "DATABASE"} ${quote(scope)}`);
            const client = await createDbMaintenanceClient(provider, databaseUrl);
            try {
                await rm(subsequent, { recursive: true, force: true });
                await run(["deploy"]);
                await client.$executeRawUnsafe(`INSERT INTO ${usage} VALUES
                    ('a', 'happier.example', 'first', ${json('{"body":1}')}),
                    ('b', 'happier.example', 'first', ${json('{"body":1}')}),
                    ('c', 'happier.example', 'second', ${json('{"body":2}')}),
                    ('a', 'example.external', 'first', ${json('{"body":3}')})`);
                const before = await client.$queryRawUnsafe<unknown[]>(
                    `SELECT ${account}, ${plugin}, ${digest}, manifest FROM ${usage} ORDER BY ${account}, ${plugin}`);
                const id = randomUUID();
                await client.$executeRawUnsafe(`INSERT INTO _prisma_migrations (id, checksum, migration_name)
                    VALUES ('${id}', '${checksum}', '${migration}')`);
                if (postgres) {
                    for (const statement of statements.slice(0, cut)) await client.$executeRawUnsafe(statement);
                } else {
                    // PREPARE and its session variable live on this one MySQL connection.
                    database.protocol = "mariadb:";
                    database.searchParams.set("allowPublicKeyRetrieval", "true");
                    const connection = await createConnection(database.toString());
                    try {
                        for (const statement of statements.slice(0, cut)) await connection.query(statement);
                    } finally { await connection.end(); }
                }
                await mkdir(subsequent);
                await writeFile(join(subsequent, "migration.sql"), sql);
                const deploy = () => deployServerMigrations({ provider, databaseUrl, env, migrationsDir, schemaPath,
                    deploy: () => run(["deploy"]) });
                if (!postgres) {
                    // MySQL commits each statement, so its operator confirms the interrupted step first.
                    await expect(deploy()).rejects.toThrow();
                    await run(["resolve", "--rolled-back", migration]);
                }
                await deploy();
                const rows = await client.$queryRawUnsafe<unknown[]>(`SELECT u.${account}, u.${plugin}, u.${digest},
                    CASE WHEN u.${plugin} LIKE 'happier.%' THEN s.manifest ELSE u.manifest END AS manifest
                    FROM ${usage} u LEFT JOIN ${shared} s ON s.${plugin} = u.${plugin} AND s.${digest} = u.${digest}
                    ORDER BY u.${account}, u.${plugin}`);
                expect(rows, `restored bodies after statement ${cut}`).toEqual(before);
                const scrubbed = await client.$queryRawUnsafe<unknown[]>(`SELECT ${account} FROM ${usage}
                    WHERE ${plugin} LIKE 'happier.%' AND manifest = ${json('{}')}`);
                expect(scrubbed).toHaveLength(3);
                expect(await client.$queryRawUnsafe(`SELECT ${plugin}, ${digest} FROM ${shared}`)).toHaveLength(2);
                const ledger = await client.$queryRawUnsafe<unknown[]>(`SELECT id FROM _prisma_migrations
                    WHERE migration_name = '${migration}' AND finished_at IS NOT NULL AND rolled_back_at IS NULL`);
                expect(ledger).toHaveLength(1);
            } finally {
                await client.$disconnect();
                await admin.$executeRawUnsafe(`DROP ${postgres ? "SCHEMA" : "DATABASE"} ${quote(scope)}${postgres ? " CASCADE" : ""}`);
            }
        }
    } finally {
        await admin.$disconnect();
        await rm(root, { recursive: true, force: true });
    }
}, 300_000);
