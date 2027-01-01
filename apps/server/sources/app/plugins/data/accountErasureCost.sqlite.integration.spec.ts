import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";

import { pendingAccountErasureKeys } from "@/app/account/erasure/accountErasureIntent";
import { createServiceAccountTokenIdentityFields } from "@/app/api/routes/connect/qualifiedConnectedAccounts/identity";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import * as blobFiles from "@/storage/blob/files";
import { db, initDbPostgres, shutdownDbClient } from "@/storage/db";
import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { describe, expect, it, vi } from "vitest";

import { deleteAccountForErasure } from "./accountDataErase";

const require = createRequire(import.meta.url);
// Generated SQLite is the real database boundary with the shared Prisma contract.
const postgres = Boolean(process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL);

interface QueryPlan {
    "Node Type": string;
    "Relation Name"?: string;
    "Actual Loops": number;
    "Actual Rows": number;
    "Rows Removed by Filter"?: number;
    Plans?: QueryPlan[];
}

const retainedHomeId = "srv_hosted_cleanup_test_home_001";

async function seedRetainedComputers(accountId: string, count: number) {
    await db.account.create({ data: { id: accountId, encryptionMode: "plain", status: "disabled" } });
    await db.simpleCache.create({ data: { key: pendingAccountErasureKeys(accountId)[0], value: "[]" } });
    const fixtures = Array.from({ length: count + 1 }, (_, index) => {
        const retained = index < count;
        const id = randomUUID();
        const resourceId = randomUUID();
        const machineId = randomUUID();
        const tokenId = randomUUID();
        const ref = { service: { pluginId: "happier.machine.e2b", localId: "e2b-account" }, accountId: `e2b-login-${index}` };
        const provision = { errorCode: `Computer ${index}` };
        const hasAgentStart = index % 2 === 0;
        const admittedInput = hasAgentStart
            ? { v: 1, homeCreation: { ...provision, agentStart: { prompt: `private instruction ${index}` } } }
            : { v: 1 };
        return {
            retained,
            expected: { id, machineId, resourceId, tokenId, admittedInput: hasAgentStart ? { v: 1, homeCreation: provision } : { v: 1 } },
            machine: { id: machineId, accountId, metadata: "private metadata" },
            managed: {
                id, custodianAccountId: accountId, homeId: retainedHomeId, enrolledMachineId: machineId,
                admittedActionRequestId: randomUUID(), admittedInput, presetId: retained ? randomUUID() : null,
                launch: {}, machineSetup: { setup: "private setup" }, retention: { kind: "until-delete" },
                wakeOnAcceptedMessage: true, allocation: retained ? "bound" : "confirmed-absent",
                bootstrapCredentialRef: { kind: "shared_resource", resourceId, resourceRevision: 1 },
            },
            secret: {
                id: resourceId, ownerAccountId: accountId, displayName: "Provider key",
                kind: "token", encryptionMode: "plain" as const, revision: 1,
                storedContent: encodeSensitiveContentForAtRestStorage({
                    contentMode: "plain",
                    keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
                    contentSchema: SavedSecretResourceStoredContentV1Schema,
                    content: { t: "plain", v: { v: 3, source: { kind: "qualified-connected-account", ref },
                        name: "Provider key", kind: "token", hostedWorkerConsents: [] } },
                }),
            },
            token: {
                id: tokenId, accountId, ...createServiceAccountTokenIdentityFields({ ref, authenticationModeId: "api-key" }),
                token: new Uint8Array([0]),
            },
            lease: { accountId, managedMachineId: id, provider: "e2b", resourceTier: "default",
                reservedCredits: 0, includedReservedCredits: 0, expiresAt: new Date(), fenceToken: randomUUID(), status: "ended" },
        };
    });
    for (const chunk of portableQueryChunks({ values: fixtures, bindingsPerValue: 20 })) {
        await db.machine.createMany({ data: chunk.map(row => row.machine) });
        await db.managedMachine.createMany({ data: chunk.map(row => row.managed) });
        await db.savedSecretResource.createMany({ data: chunk.map(row => row.secret) });
        await db.serviceAccountToken.createMany({ data: chunk.map(row => row.token) });
        await db.hostedSandboxLease.createMany({ data: chunk.map(row => row.lease) });
    }
    return fixtures.filter(row => row.retained).map(row => row.expected);
}

describe("Account erasure resource census cost", () => {
    async function checkRetainedErasure(sizes: readonly number[]) {
        const harness = await createLightSqliteHarness({ tempDirPrefix: "account-erase-retained-", initAuth: false, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: retainedHomeId } });
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        const statements: Array<{ query: string; params: string }> = [];
        onDbClientQuery(client, event => statements.push(event));
        const originalTransaction = db.$transaction;
        db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
            return Reflect.apply(client.$transaction, client, args);
        } });
        try {
            const counts = [];
            for (const size of sizes) {
                const accountId = randomUUID();
                const retained = await seedRetainedComputers(accountId, size);
                statements.length = 0;
                const result = await deleteAccountForErasure({ accountId });
                expect(result.status).toBe("disabled_pending_completion");
                const maxBindings = Math.max(...statements.map(({ params }) => JSON.parse(params).length));
                console.info(`retained erasure computers=${size} statements=${statements.length} maxBindings=${maxBindings}`);
                counts.push(statements.length);
                expect(maxBindings).toBeLessThanOrEqual(999);
                const administratorReads = statements.filter(({ query }) => /^SELECT[^]*WHERE[^]*`homeRole` IN/.test(query));
                expect(administratorReads).not.toHaveLength(0);
                for (const { query, params } of administratorReads) {
                    const plan = await db.$queryRawUnsafe<Array<{ detail: string }>>(`EXPLAIN QUERY PLAN ${query}`, ...JSON.parse(params));
                    expect(plan.map(step => step.detail)).not.toContainEqual(expect.stringMatching(/^SCAN (?:main\.)?Account\b/));
                }
                const managed = await db.managedMachine.findMany({ where: { custodianAccountId: accountId },
                    select: { id: true, admittedInput: true, machineSetup: true } });
                expect(managed.sort((a, b) => a.id.localeCompare(b.id))).toEqual(retained
                    .map(({ id, admittedInput }) => ({ id, admittedInput, machineSetup: null }))
                    .sort((a, b) => a.id.localeCompare(b.id)));
                const machines = await db.machine.findMany({ where: { accountId }, select: { id: true, metadata: true } });
                expect(machines.sort((a, b) => a.id.localeCompare(b.id))).toEqual(retained
                    .map(({ machineId: id }) => ({ id, metadata: "" })).sort((a, b) => a.id.localeCompare(b.id)));
                const secrets = await db.savedSecretResource.findMany({ where: { ownerAccountId: accountId }, select: { id: true } });
                expect(secrets.map(row => row.id).sort()).toEqual(retained.map(row => row.resourceId).sort());
                const tokens = await db.serviceAccountToken.findMany({ where: { accountId }, select: { id: true } });
                expect(tokens.map(row => row.id).sort()).toEqual(retained.map(row => row.tokenId).sort());
                const leases = await db.hostedSandboxLease.findMany({ where: { accountId }, select: { managedMachineId: true } });
                expect(leases.map(row => row.managedMachineId).sort()).toEqual(retained.map(row => row.id).sort());
            }
            return counts;
        } finally {
            db.$transaction = originalTransaction;
            await client.$disconnect();
            await harness.close();
        }
    }

    it.skipIf(postgres)("erases content for 2 and 20 retained computers in the same number of statements", async () => {
        const [two, twenty] = await checkRetainedErasure([2, 20]);
        expect(twenty).toBe(two);
    });

    it.skipIf(postgres)("erases content with over 999 retained computers, preserving exactly their cleanup rows", async () => {
        await checkRetainedErasure([1001]);
    });

    it.skipIf(postgres)("clears every direct Account reference while a file keeps erasure pending", async () => {
        const harness = await createLightSqliteHarness({ tempDirPrefix: "account-erase-pending-coverage-", initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: "1" } });
        const client = await createDbMaintenanceClient("sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        const statements: string[] = [];
        onDbClientQuery(client, event => statements.push(event.query));
        const originalTransaction = db.$transaction;
        const removeFile = vi.spyOn(blobFiles, "deletePublicFile").mockRejectedValue(new Error("Storage unavailable"));
        const removeArtifactFile = vi.spyOn(blobFiles, "deletePrivateFile").mockRejectedValue(new Error("Private storage unavailable"));
        const removePetAsset = vi.spyOn(blobFiles.accountPetPrivateFiles, "deletePrivateFile").mockResolvedValue();
        try {
            const accountId = "pending-erasure-coverage";
            await db.account.create({ data: { id: accountId, encryptionMode: "plain" } });
            await db.uploadedFile.create({ data: { accountId, path: "erasure-coverage-file" } });
            const design = await db.artifact.create({ data: { id: "coverage-design", accountId,
                header: Buffer.from([1]), body: Buffer.from([1]), dataEncryptionKey: Buffer.from([1]),
                blobs: { create: { id: "coverage-design-picture", storageKey: "coverage/design-picture.png",
                    encryptionMode: "plain", storedSizeBytes: 1n } },
                designBuilds: { create: { number: 1, requestId: "coverage-build", manifest: Buffer.from([1]),
                    decisions: Buffer.from([2]), decisionVersion: 1,
                    blobIds: ["coverage-design-picture"], storedSizeBytes: 2n } },
            } });
            const recipient = await db.account.create({ data: { encryptionMode: "plain" } });
            const session = await db.session.create({
                data: { accountId, tag: "coverage-session", encryptionMode: "plain", metadata: "{}" },
            });
            await db.sessionGrant.create({
                data: { sessionId: session.id, principalKind: "account", accountId: recipient.id, createdByAccountId: accountId },
            });
            await db.projectSource.create({
                data: { createdByAccountId: accountId, owner: { kind: "account", accountId }, name: "Source", audience: [], attachments: [] },
            });
            const pet = await db.accountPetPackage.create({
                data: { id: "coverage-pet", accountId, packageFormat: "codexAtlasV1", manifest: {}, digest: "sha256:pet",
                    sizeBytes: 1, origin: { kind: "manualImport" } },
            });
            await db.accountPetAsset.create({
                data: { id: "coverage-pet-asset", accountId, petPackageId: pet.id, storageKind: "privateFile",
                    objectKey: "coverage/pet.png", byteLength: 1, mediaType: "image/png", digest: "sha256:asset" },
            });
            const tables = await client.$queryRaw<Array<{ name: string }>>`
                SELECT DISTINCT tbl.name FROM sqlite_schema tbl, pragma_foreign_key_list(tbl.name) fk
                WHERE tbl.type = 'table' AND fk."table" = 'Account' ORDER BY tbl.name
            `;
            db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
                return Reflect.apply(client.$transaction, client, args);
            } });
            expect(await deleteAccountForErasure({ accountId })).toEqual({ status: "disabled_pending_completion" });
            expect(await db.artifact.findUnique({ where: { id: design.id } })).not.toBeNull();
            expect(await db.artifactDesignBuild.count({ where: { artifactId: design.id } })).toBe(0);
            const written = new Set(statements.flatMap(query => {
                const table = /^(?:DELETE FROM|UPDATE) ["`]?(?:main["`]?\.)?["`]?([^"` ]+)["`]? /i.exec(query)?.[1];
                return table ? [table] : [];
            }));
            expect(tables).toContainEqual({ name: "AccountSignIn" });
            const exceptions = new Set([
                "UploadedFile", // The failed object still needs its locator.
                // Writes require an admitted deployment graph, covered by deploymentDisposition.
                "Deployment", "DeploymentDomain", "DeploymentEnvironment", "DeploymentEnvironmentDeployer", "DeploymentTargetLink",
                // Writes require a webhook endpoint, covered by the Webhooks Account deletion integration file.
                "PluginWebhookEndpoint",
            ]);
            expect(tables.map(({ name }) => name).filter(table => !written.has(table) && !exceptions.has(table))).toEqual([]);
        } finally {
            db.$transaction = originalTransaction;
            removePetAsset.mockRestore();
            removeArtifactFile.mockRestore();
            removeFile.mockRestore();
            await client.$disconnect();
            await harness.close();
        }
    });

    it.each([0, 1000])("erases an empty Account with %i unrelated resources without resource scans", async (size) => {
        if (postgres) {
            initDbPostgres();
            await db.$connect();
        }
        const harness = postgres ? { close: shutdownDbClient } : await createLightSqliteHarness({ tempDirPrefix: "account-erase-cost-", initAuth: false,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: "1" } });
        const client = await createDbMaintenanceClient(postgres ? "postgres" : "sqlite", undefined, { log: [{ emit: "event", level: "query" }] });
        const statements: Array<{ query: string; params: string }> = [];
        onDbClientQuery(client, event => statements.push(event));
        const originalTransaction = db.$transaction;
        process.env.HAPPIER_FEATURE_TEAMS__ENABLED = "1";
        try {
            await db.account.createMany({ data: Array.from({ length: 100 }, (_, i) => ({ id: `erase-cost-${i}`, encryptionMode: "plain" })) });
            await db.session.createMany({ data: Array.from({ length: size }, (_, i) => ({ id: `erase-session-${i}`,
                accountId: `erase-cost-${i % 100}`, tag: `erase-${i}`, encryptionMode: "plain", metadata: "{}" })) });
            await db.machine.createMany({ data: Array.from({ length: size }, (_, i) => ({ id: `erase-machine-${i}`,
                accountId: `erase-cost-${i % 100}`, metadata: "{}" })) });
            await db.team.createMany({ data: Array.from({ length: size / 10 }, (_, i) => ({ id: `erase-team-${i}`, name: `Unrelated ${i}` })) });
            await db.teamGroup.createMany({ data: Array.from({ length: size / 10 }, (_, i) => ({ id: `erase-group-${i}`,
                teamId: `erase-team-${i}`, name: "Group" })) });
            await db.discussion.createMany({ data: Array.from({ length: size }, (_, i) => ({ id: `erase-discussion-${i}`,
                ownerAccountId: `erase-cost-${i % 100}`, encryptionMode: "plain", dataEncryptionKey: new Uint8Array([0]),
                creationLocalId: `erase-discussion-${i}`, creationEqualityEvidenceV1: {}, titleContent: {}, lastMessageAt: new Date() })) });
            // Retained foreign grants exercise the unindexed creator arms reserved for B6.
            // Ten grants of each kind per resource: 60,000 unrelated grant rows at crowded scale.
            for (let recipient = 0; recipient < 10; recipient++) {
                await db.machineGrant.createMany({ data: (Array.from({ length: size }, (_, i) => ({ machineId: `erase-machine-${i}`,
                    accountId: `erase-cost-${recipient}`, createdByAccountId: `erase-cost-${i % 100}`, accessLevel: "view", principalKind: 'account' }))) });
                await db.discussionGrant.createMany({ data: Array.from({ length: size }, (_, i) => ({ principalKind: 'account', discussionId: `erase-discussion-${i}`,
                    accountId: `erase-cost-${recipient}`, createdByAccountId: `erase-cost-${i % 100}`, accessLevel: "view" })) });
                await db.machineGrant.createMany({ data: (Array.from({ length: size }, (_, i) => ({ machineId: `erase-machine-${i}`,
                    teamId: `erase-team-${recipient}`, createdByAccountId: `erase-cost-${i % 100}`, accessLevel: "view", principalKind: 'team' }))) });
                await db.discussionGrant.createMany({ data: Array.from({ length: size }, (_, i) => ({ principalKind: 'team', discussionId: `erase-discussion-${i}`,
                    teamId: `erase-team-${recipient}`, createdByAccountId: `erase-cost-${i % 100}`, accessLevel: "view" })) });
                await db.machineGrant.createMany({ data: (Array.from({ length: size }, (_, i) => ({ machineId: `erase-machine-${i}`,
                    teamGroupId: `erase-group-${recipient}`, createdByAccountId: `erase-cost-${i % 100}`, accessLevel: "view", principalKind: 'group' }))) });
                await db.discussionGrant.createMany({ data: Array.from({ length: size }, (_, i) => ({ principalKind: 'group', discussionId: `erase-discussion-${i}`,
                    teamGroupId: `erase-group-${recipient}`, createdByAccountId: `erase-cost-${i % 100}`, accessLevel: "view" })) });
            }
            const owner = "erasure-cost-target";
            await db.account.create({ data: { id: owner, encryptionMode: "plain" } });
            // Observe the real erasure owner through the database transport boundary.
            db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
                return Reflect.apply(client.$transaction, client, args);
            } });
            const started = performance.now();
            expect(await deleteAccountForErasure({ accountId: owner })).toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
            console.info(`erasure elapsedMs=${Math.round(performance.now() - started)} size=${size} statements=${statements.length}`);
            expect(await db.account.findUnique({ where: { id: owner } })).toBeNull();
            expect(await db.session.count()).toBe(size);
            const creatorReads = statements.filter(({ query }) => /^SELECT /.test(query) && /FROM ["`]?(?:(?:main|public)["`]?\.)?["`]?(Machine|Discussion)Grant["`]? /.test(query) && /WHERE .*createdByAccountId/.test(query));
            console.info(`creator queries=${creatorReads.length}`);
            if (postgres && size > 0) {
                let removed = 0;
                let executionMs = 0;
                for (const statement of creatorReads) {
                    const plan = await client.$queryRawUnsafe<Array<{ "QUERY PLAN": string }>>(`EXPLAIN (ANALYZE) ${statement.query}`, ...JSON.parse(statement.params));
                    for (const step of plan) {
                        removed += Number(/Rows Removed by Filter: (\d+)/.exec(step["QUERY PLAN"])?.[1] ?? 0);
                        executionMs += Number(/Execution Time: ([\d.]+)/.exec(step["QUERY PLAN"])?.[1] ?? 0);
                    }
                }
                console.info(`creator rowsVisited=${removed} executionMs=${executionMs.toFixed(3)}`);
            }
            const census = statements.filter(({ query }) => /^SELECT .* FROM [`"]?(?:(?:main|public)["`]?\.)?[`"]?(Session|SessionShare|Machine|Discussion)[`"]? /i.test(query));
            const scans: string[] = [];
            let resourceRowsVisited = 0;
            for (const statement of census) {
                if (postgres) {
                    const plan = await client.$queryRawUnsafe<Array<{ "QUERY PLAN": Array<{ Plan: QueryPlan }> }>>(`EXPLAIN (ANALYZE, FORMAT JSON) ${statement.query}`, ...JSON.parse(statement.params));
                    const visit = (step: QueryPlan) => {
                        if (/^(Session|Machine|Discussion)$/.test(step["Relation Name"] ?? "")) {
                            resourceRowsVisited += step["Actual Loops"] * (step["Actual Rows"] + (step["Rows Removed by Filter"] ?? 0));
                        }
                        if (size > 0 && step["Node Type"] === "Seq Scan" && /^(Session|Machine|Discussion)$/.test(step["Relation Name"] ?? "")
                            && step["Actual Loops"] > 0 && step["Actual Rows"] + (step["Rows Removed by Filter"] ?? 0) > 0) {
                            scans.push(`${step["Relation Name"]}: ${JSON.stringify(step)}; ${statement.query}`);
                        }
                        for (const child of step.Plans ?? []) visit(child);
                    };
                    for (const row of plan) for (const entry of row["QUERY PLAN"]) visit(entry.Plan);
                } else {
                    const plan = await client.$queryRawUnsafe<Array<{ detail: string }>>(`EXPLAIN QUERY PLAN ${statement.query}`, ...JSON.parse(statement.params));
                    for (const step of plan) if (/^SCAN /i.test(step.detail)) scans.push(step.detail);
                    resourceRowsVisited += (await client.$queryRawUnsafe<unknown[]>(statement.query, ...JSON.parse(statement.params))).length;
                }
            }
            console.info(`resource rowsVisited=${resourceRowsVisited} scans=${scans.length}`);
            expect(resourceRowsVisited, "An empty Account's erasure must not visit unrelated resources").toBe(0);
            expect(scans, "Account census must seek grant indexes rather than scan Home resource tables").toEqual([]);

        } finally {
            db.$transaction = originalTransaction;
            if (postgres) {
                await db.machine.deleteMany({ where: { id: { startsWith: "erase-machine-" } } });
                await db.discussion.deleteMany({ where: { id: { startsWith: "erase-discussion-" } } });
                await db.session.deleteMany({ where: { id: { startsWith: "erase-session-" } } });
                await db.account.deleteMany({ where: { id: { startsWith: "erase-cost-" } } });
                await db.team.deleteMany({ where: { id: { startsWith: "erase-team-" } } });
            }
            await client.$disconnect();
            await harness.close();
        }
    });
});
