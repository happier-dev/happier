import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openCurrentDatabase } from "./releasedUpgrade.testkit";

const serverRoot = join(import.meta.dirname, "..", "..");

async function read(relativePath: string): Promise<string> {
    return await readFile(join(serverRoot, relativePath), "utf8");
}

function model(schema: string, name: string): string {
    const match = schema.match(new RegExp(`model\\s+${name}\\s+\\{([\\s\\S]*?)\\n\\}`, "m"));
    if (!match?.[1]) {
        throw new Error(`model ${name} not found`);
    }
    return match[1];
}

function optionalScalarPattern(field: string, scalar: string): RegExp {
    return new RegExp(
        `^\\s*${field}\\s+${scalar}\\?(?:\\s+@db\\.[^\\s]+)?\\s*$`,
        "m",
    );
}

function uniqueScalarPattern(field: string): RegExp {
    return new RegExp(
        `^\\s*${field}\\s+String(?:\\s+@db\\.[^\\s]+)?\\s+@unique\\s*$`,
        "m",
    );
}

function uniqueOptionalScalarPattern(field: string): RegExp {
    return new RegExp(
        `^\\s*${field}\\s+String\\?(?:\\s+@db\\.[^\\s]+)?\\s+@unique\\s*$`,
        "m",
    );
}

describe("plugin webhook ingress persistence contract", () => {
    const schemaPaths = [
        "prisma/schema.prisma",
        "prisma/sqlite/schema.prisma",
        "prisma/mysql/schema.prisma",
    ] as const;

    it.each(schemaPaths)("keeps exactly the five webhook custody models in %s", async (schemaPath) => {
        const schema = await read(schemaPath);
        const route = model(schema, "PluginWebhookRoute");
        const endpoint = model(schema, "PluginWebhookEndpoint");
        const operation = model(schema, "PluginWebhookEndpointOperation");
        const credential = model(schema, "PluginWebhookCredential");
        const delivery = model(schema, "PluginWebhookDelivery");

        expect(route).toMatch(uniqueScalarPattern("opaqueRouteId"));
        expect(route).toMatch(/^\s*verifierKind\s+String\b/m);
        expect(route).toMatch(/^\s*routingKind\s+String\b/m);
        expect(route).toMatch(optionalScalarPattern("operatorPluginId", "String"));
        expect(route).toMatch(optionalScalarPattern("operatorWebhookContributionId", "String"));
        expect(route).toMatch(uniqueOptionalScalarPattern("currentCredentialId"));
        expect(route).toMatch(uniqueOptionalScalarPattern("previousCredentialId"));
        expect(route).toMatch(/^\s*currentCredential\s+PluginWebhookCredential\?\s+@relation\("PluginWebhookRouteCurrentCredential", fields: \[currentCredentialId\], references: \[id\], onDelete: Restrict, onUpdate: Restrict\)\s*$/m);
        expect(route).toMatch(/^\s*previousCredential\s+PluginWebhookCredential\?\s+@relation\("PluginWebhookRoutePreviousCredential", fields: \[previousCredentialId\], references: \[id\], onDelete: Restrict, onUpdate: Restrict\)\s*$/m);
        expect(route).not.toMatch(/^\s*accountId\s+/m);
        expect(route).not.toMatch(/^\s*providerInstallationId\s+/m);
        expect(route).toContain(
            "@@unique([operatorPluginId, operatorWebhookContributionId], map: \"plugin_webhook_route_operator_contribution_key\")",
        );

        expect(endpoint).toMatch(/^\s*id\s+String(?:\s+@db\.[^\s]+)?\s+@id\b/m);
        for (const field of [
            "accountId",
            "pluginId",
            "webhookContributionId",
            "handlerActionId",
            "sourceInstanceId",
            "ensureIdempotencyKey",
            "ensureRequestFingerprint",
            "setupKind",
            "targetMachineId",
            "targetMachineInstallationId",
            "targetMaterializationId",
            "targetPluginVersion",
        ]) {
            expect(endpoint).toMatch(optionalScalarPattern(field, "String"));
        }
        for (const field of [
            "previousTargetMachineId",
            "previousTargetMachineInstallationId",
            "previousTargetMaterializationId",
            "previousTargetPluginVersion",
        ]) {
            expect(endpoint).toMatch(optionalScalarPattern(field, "String"));
        }
        expect(endpoint).toMatch(/^\s*routeId\s+String\b/m);
        expect(endpoint).toMatch(optionalScalarPattern("providerInstallationId", "String"));
        expect(endpoint).toMatch(optionalScalarPattern("releasedAt", "DateTime"));
        expect(endpoint).toMatch(optionalScalarPattern("tombstoneExpiresAt", "DateTime"));
        // Detachment is the canonical Account-deletion owner's transaction, never an FK side effect.
        expect(endpoint).toMatch(/^\s*account\s+Account\?\s+@relation\(fields: \[accountId\], references: \[id\], onDelete: Restrict, onUpdate: Restrict\)\s*$/m);
        expect(endpoint).toContain("@@unique([accountId, ensureIdempotencyKey])");
        expect(endpoint).toContain(
            "@@unique([accountId, pluginId, webhookContributionId, sourceInstanceId, checkIdDigest], map: \"plugin_webhook_endpoint_account_contribution_source_key\")",
        );
        expect(endpoint).toContain("@@unique([routeId, providerInstallationId])");
        expect(endpoint).toContain("@@index([tombstoneExpiresAt])");
        expect(endpoint).toMatch(/^\s*operations\s+PluginWebhookEndpointOperation\[\]\s*$/m);

        expect(operation).toMatch(/^\s*id\s+String(?:\s+@db\.[^\s]+)?\s+@id\b/m);
        expect(operation).toMatch(/^\s*accountId\s+String\b/m);
        expect(operation).toMatch(/^\s*endpointId\s+String\b/m);
        expect(operation).toMatch(/^\s*operationKind\s+String\b/m);
        expect(operation).toMatch(/^\s*idempotencyKey\s+String\b/m);
        expect(operation).toMatch(/^\s*expectedRevision\s+Int\b/m);
        for (const field of [
            "requestTargetMachineId",
            "requestTargetMaterializationId",
            "requestTargetPluginId",
            "resultPreviousTargetMachineId",
            "resultPreviousTargetMaterializationId",
            "resultPreviousTargetPluginId",
            "resultTargetMachineId",
            "resultTargetMaterializationId",
            "resultTargetPluginId",
        ]) {
            expect(operation).toMatch(optionalScalarPattern(field, "String"));
        }
        expect(operation).toMatch(/^\s*resultKind\s+String\b/m);
        expect(operation).toMatch(/^\s*resultRevision\s+Int\b/m);
        expect(operation).toMatch(/^\s*account\s+Account\s+@relation\(fields: \[accountId\], references: \[id\], onDelete: Cascade\)\s*$/m);
        expect(operation).toMatch(/^\s*endpoint\s+PluginWebhookEndpoint\s+@relation\(fields: \[endpointId\], references: \[id\], onDelete: Cascade\)\s*$/m);
        expect(operation).toContain("@@unique([endpointId, idempotencyKey])");
        expect(operation).toContain("@@index([accountId])");
        expect(operation).not.toMatch(/^\s*(?:actionKind|requestFingerprint)\s+/m);
        expect(operation).not.toMatch(/^\s*result\s+Json\b/m);
        expect(operation).not.toContain("@@unique([endpointId, actionKind, idempotencyKey])");
        expect(operation).not.toMatch(/^\s*(?:request|result(?:Previous)?)Target(?:ServerIdentity|MachineInstallation|PluginVersion)Id\s+/m);
        if (schemaPath === "prisma/mysql/schema.prisma") {
            expect(operation).toMatch(/^\s*id\s+String\s+@db\.VarChar\(25\)\s+@id\b/m);
            expect(operation).toMatch(/^\s*endpointId\s+String\s+@db\.VarChar\(28\)(?:\s|$)/m);
            expect(operation).toMatch(/^\s*idempotencyKey\s+String\s+@db\.VarChar\(128\)(?:\s|$)/m);
            expect(operation).toMatch(/^\s*resultKind\s+String\s+@db\.VarChar\(32\)(?:\s|$)/m);
            expect(operation).toMatch(/^\s*resultTargetMaterializationId\s+String\?\s+@db\.VarChar\(256\)(?:\s|$)/m);
        }

        expect(credential).toMatch(uniqueScalarPattern("credentialVersionId"));
        expect(credential).toMatch(/^\s*encryptedSecret\s+Bytes\b/m);
        expect(credential).toMatch(/^\s*state\s+String\b/m);
        expect(credential).toMatch(optionalScalarPattern("acceptUntil", "DateTime"));

        expect(delivery).toMatch(uniqueScalarPattern("deliveryIdentityDigest"));
        expect(endpoint).not.toMatch(/^\s*(?:previous)?targetServerIdentityId\s+/mi);
        expect(delivery).not.toMatch(/^\s*targetServerIdentityId\s+/m);
        expect(delivery).toMatch(optionalScalarPattern("payload", "Json"));
        expect(delivery).toMatch(optionalScalarPattern("automationAdmissionUnresolved", "Json"));
        expect(delivery).toMatch(/^\s*payloadBytes\s+BigInt\b/m);
        expect(delivery).toMatch(/^\s*state\s+String\b/m);
        expect(delivery).toMatch(/^\s*metadataDeleteAt\s+DateTime\b/m);
        if (schemaPath === "prisma/mysql/schema.prisma") {
            expect(delivery).toContain(
                "@@index([targetMachineId(length: 64), targetMachineInstallationId(length: 64), targetMaterializationId(length: 64), state(length: 32), nextAttemptAt], map: \"plugin_webhook_delivery_target_claim_idx\")",
            );
        } else {
            expect(delivery).toContain(
                "@@index([targetMachineId, targetMachineInstallationId, targetMaterializationId, state, nextAttemptAt], map: \"plugin_webhook_delivery_target_claim_idx\")",
            );
        }
        expect(delivery).toContain("@@index([state, leaseExpiresAt])");
        expect(delivery).toContain("@@index([endpointId, state])");
        expect(delivery).toContain("@@index([accountId, state])");
        expect(delivery).toContain("@@index([payloadPurgeAt])");
        expect(delivery).toContain("@@index([metadataDeleteAt])");

        // PEP1 remains unapproved: webhook ingress owns no transition participant or stage row.
        expect(schema).not.toMatch(/PluginWebhook(?:Delivery|Endpoint|Route).*Stage/);
        // Ingress custody has no scan cursor, provider recovery owner, or second queue table.
        expect(schema).not.toMatch(/PluginWebhook(?:Scan|Recovery|Cursor|Queue)/);
    });

    it.each(["sqlite", "postgres"] as const)("keeps a shared installation reserved after its Account is gone and frees it on release on %s", async (provider) => {
        const db = await openCurrentDatabase(provider);
        const operation = (id: string, idempotencyKey: string, targetMachineId: string | null) => db.execute(`
            INSERT INTO "PluginWebhookEndpointOperation" (
                "id", "accountId", "endpointId", "operationKind", "idempotencyKey", "expectedRevision",
                "requestTargetMachineId", "resultKind", "resultRevision", "createdAt"
            ) VALUES (
                '${id}', 'account-1', 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', 'revoke', '${idempotencyKey}', 2,
                ${targetMachineId ? `'${targetMachineId}'` : "NULL"}, 'revoked', 3, CURRENT_TIMESTAMP
            )`);
        const endpoint = (id: string, accountId: string, installation: string) => db.execute(`
            INSERT INTO "PluginWebhookEndpoint" (
                "id", "routeId", "accountId", "routingKind", "providerInstallationId", "enabled", "revision", "updatedAt"
            ) VALUES ('${id}', 'route-1', '${accountId}', 'providerInstallation', '${installation}', TRUE, 1, CURRENT_TIMESTAMP)`);
        try {
            await db.execute(`
                INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES ('account-1', 'key-1', CURRENT_TIMESTAMP),
                    ('account-2', 'key-2', CURRENT_TIMESTAMP), ('account-3', 'key-3', CURRENT_TIMESTAMP);
                INSERT INTO "PluginWebhookRoute" (
                    "id", "opaqueRouteId", "verifierKind", "routingKind",
                    "operatorPluginId", "operatorWebhookContributionId", "enabled", "policyVersion",
                    "createdAt", "updatedAt"
                ) VALUES (
                    'route-1', 'route-opaque-1', 'github_hmac_sha256_v1', 'providerInstallation',
                    'io.happier.github', 'github-events', TRUE, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                );
                INSERT INTO "PluginWebhookEndpoint" (
                    "id", "accountId", "pluginId", "webhookContributionId", "handlerActionId",
                    "sourceInstanceId", "ensureIdempotencyKey", "ensureRequestFingerprint", "setupKind",
                    "routeId", "routingKind", "providerInstallationId", "enabled", "revision",
                    "targetMachineId", "targetMachineInstallationId",
                    "targetMaterializationId", "targetPluginVersion",
                    "createdAt", "updatedAt"
                ) VALUES (
                    'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', 'account-1', 'io.happier.github', 'github-events', 'handle',
                    'source-1', 'ensure-1', 'request-1', 'githubSharedInstallationV1',
                    'route-1', 'providerInstallation', '123', TRUE, 1,
                    'machine-1', 'machine-install-1', 'materialization-1', '1.0.0',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                );
                INSERT INTO "PluginWebhookEndpointOperation" (
                    "id", "accountId", "endpointId", "operationKind", "idempotencyKey", "expectedRevision",
                    "requestTargetMachineId", "requestTargetMaterializationId", "requestTargetPluginId",
                    "resultKind", "resultRevision",
                    "resultPreviousTargetMachineId", "resultPreviousTargetMaterializationId", "resultPreviousTargetPluginId",
                    "resultTargetMachineId", "resultTargetMaterializationId", "resultTargetPluginId", "createdAt"
                ) VALUES (
                    'endpoint-operation-1', 'account-1', 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', 'retarget', 'retarget-1', 1,
                    'machine-2', 'materialization-2', 'io.happier.github',
                    'retargeted', 2,
                    'machine-1', 'materialization-1', 'io.happier.github',
                    'machine-2', 'materialization-2', 'io.happier.github', CURRENT_TIMESTAMP
                );
                INSERT INTO "PluginWebhookDelivery" (
                    "id", "endpointId", "accountId", "routeId", "deliveryIdentityDigest", "verifierKind",
                    "targetMachineId", "targetMachineInstallationId",
                    "targetMaterializationId", "targetPluginId", "targetPluginVersion", "payloadKind", "payload",
                    "endpointRevision", "endpointWebhookContributionId", "endpointHandlerActionId", "endpointSourceInstanceId",
                    "payloadBytes", "wireVersion", "payloadVersion", "state", "nextAttemptAt", "metadataDeleteAt",
                    "receivedAt", "updatedAt"
                ) VALUES (
                    'delivery-1', 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', 'account-1', 'route-1',
                    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'github_hmac_sha256_v1',
                    'machine-1', 'machine-install-1', 'materialization-1', 'io.happier.github', '1.0.0',
                    'plain', '{}', 1, 'github-events', 'handle', 'source-1', 2, 1, 1, 'queued', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP,
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                );
            `);
            await expect(operation("reused-key", "retarget-1", null)).rejects.toThrow();
            await expect(operation("revoke-with-target", "revoke-1", "machine-2")).rejects.toThrow();
            await db.execute('DELETE FROM "PluginWebhookDelivery"');
            // A direct Account deletion cannot detach an active binding behind the owner's back.
            await expect(db.execute(`DELETE FROM "Account" WHERE "id" = 'account-1'`)).rejects.toThrow();
            await db.execute(`
                UPDATE "PluginWebhookEndpoint"
                SET
                    "accountId" = NULL,
                    "pluginId" = NULL,
                    "webhookContributionId" = NULL,
                    "handlerActionId" = NULL,
                    "sourceInstanceId" = NULL,
                    "ensureIdempotencyKey" = NULL,
                    "ensureRequestFingerprint" = NULL,
                    "setupKind" = NULL,
                    "targetMachineId" = NULL,
                    "targetMachineInstallationId" = NULL,
                    "targetMaterializationId" = NULL,
                    "targetPluginVersion" = NULL,
                    "previousTargetMachineId" = NULL,
                    "previousTargetMachineInstallationId" = NULL,
                    "previousTargetMaterializationId" = NULL,
                    "previousTargetPluginVersion" = NULL,
                    "enabled" = FALSE,
                    "revokedAt" = NULL,
                    "releasedAt" = CURRENT_TIMESTAMP,
                    "tombstoneExpiresAt" = CURRENT_TIMESTAMP
                WHERE "id" = 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA';
                DELETE FROM "Account" WHERE "id" = 'account-1';
            `);
            expect(await db.query('SELECT "accountId", "routeId", "providerInstallationId" FROM "PluginWebhookEndpoint"'))
                .toEqual([{ accountId: null, routeId: "route-1", providerInstallationId: "123" }]);
            expect(await db.query('SELECT "id" FROM "PluginWebhookEndpointOperation"')).toEqual([]);
            await expect(endpoint("reserved", "account-2", "123")).rejects.toThrow();

            const installation = "a".repeat(64);
            await endpoint("old-binding", "account-2", installation);
            await expect(db.execute(`UPDATE "PluginWebhookEndpoint" SET "providerInstallationId" = NULL WHERE "id" = 'old-binding'`)).rejects.toThrow();
            await db.execute(`UPDATE "PluginWebhookEndpoint" SET "providerInstallationId" = NULL, "releasedAt" = CURRENT_TIMESTAMP, "enabled" = FALSE
                WHERE "id" = 'old-binding'`);
            await endpoint("new-binding", "account-3", installation);
            expect(await db.query(`SELECT "accountId" FROM "PluginWebhookEndpoint" WHERE "providerInstallationId" = '${installation}'`))
                .toEqual([{ accountId: "account-3" }]);
        } finally {
            await db.close();
        }
    }, 60_000);
});
