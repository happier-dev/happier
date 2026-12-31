import { randomUUID } from "node:crypto";

import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 } from "@happier-dev/protocol/plugins/contributions/webhooks";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import {
    findActivePluginWebhookRouteV1,
    readEnabledSharedGitHubEndpointPermissionsV1,
    resolveActivePluginWebhookEndpointV1,
    resolveSignedSharedWebhookRouteInTxV1,
} from "./routeStore";
import { DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1 } from "./routingKind";

describe("plugin webhook route custody", () => {
    let harness: LightSqliteHarness | undefined;
    let sqlStatements: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-webhook-routes-",
            initAuth: false,
            onSqliteStatementAttempt: sql => sqlStatements.push(sql),
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        harness?.resetEnv();
        await harness?.resetDbTables([
            () => db.pluginWebhookDelivery.deleteMany(),
            () => db.pluginWebhookEndpoint.deleteMany(),
            () => db.pluginWebhookRoute.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function createAccountEndpoint(params: { suffix: string; enabled?: boolean; revokedAt?: Date }) {
        const account = await db.account.create({
            data: { id: `account-${params.suffix}`, publicKey: null, encryptionMode: "plain" },
        });
        const route = await db.pluginWebhookRoute.create({
            data: {
                id: `route-${params.suffix}`,
                opaqueRouteId: `opaque-${params.suffix}`,
                verifierKind: "github_hmac_sha256_v1",
                routingKind: "accountEndpoint",
                enabled: params.enabled,
                revokedAt: params.revokedAt,
            },
        });
        const endpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: `wh_ep_AAECAwQFBgcICQoLDA0O${params.suffix === "a" ? "Dw" : "DA"}`,
                accountId: account.id,
                pluginId: "acme.github",
                webhookContributionId: "github-events",
                handlerActionId: "handle-webhook",
                sourceInstanceId: `source-${params.suffix}`,
                ensureIdempotencyKey: `idempotency-${params.suffix}-0001`,
                ensureRequestFingerprint: params.suffix.repeat(64),
                setupKind: "accountEndpointV1",
                routeId: route.id,
                routingKind: "accountEndpoint",
                targetMachineId: "machine-1",
                targetMachineInstallationId: "installation-1",
                targetMaterializationId: "materialization-1",
                targetPluginVersion: "1.0.0",
            },
        });
        await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { accountEndpointId: endpoint.id } });
        return { account, route, endpoint };
    }

    it("makes unknown, disabled, and revoked public routes indistinguishable", async () => {
        await createAccountEndpoint({ suffix: "a", enabled: false });
        await createAccountEndpoint({ suffix: "b", revokedAt: new Date("2026-08-10T00:00:00.000Z") });

        await expect(findActivePluginWebhookRouteV1("unknown")).resolves.toBeNull();
        await expect(findActivePluginWebhookRouteV1("opaque-a")).resolves.toBeNull();
        await expect(findActivePluginWebhookRouteV1("opaque-b")).resolves.toBeNull();
    });

    it("resolves an active Account route only through its bound active endpoint", async () => {
        const fixture = await createAccountEndpoint({ suffix: "a" });
        const route = await findActivePluginWebhookRouteV1(fixture.route.opaqueRouteId);
        expect(route).toEqual({
            routeId: fixture.route.id,
            verifierKind: "github_hmac_sha256_v1",
            routingKind: "accountEndpoint",
            policyVersion: 1,
        });
        await expect(resolveActivePluginWebhookEndpointV1({
            routeId: fixture.route.id,
            routingKind: "accountEndpoint",
        })).resolves.toMatchObject({
            endpointId: fixture.endpoint.id,
            accountId: fixture.account.id,
            pluginId: "acme.github",
            targetMaterialization: {
                machineId: "machine-1",
                materializationId: "materialization-1",
                pluginId: "acme.github",
            },
            targetMachineInstallationId: "installation-1",
        });
        await db.pluginWebhookEndpoint.update({ where: { id: fixture.endpoint.id }, data: { enabled: false } });
        await expect(resolveActivePluginWebhookEndpointV1({
            routeId: fixture.route.id,
            routingKind: "accountEndpoint",
        })).resolves.toBeNull();
    });

    it("forwards only permissions whose automation and trigger are enabled", async () => {
        const fixture = await createAccountEndpoint({ suffix: "a" });
        const automation = await db.automation.create({ data: {
            accountId: fixture.account.id, enabled: true, name: "Webhook automation", templateCiphertext: "{}",
        } });
        const trigger = await db.automationTrigger.create({ data: {
            automationId: automation.id, enabled: true, kind: "pluginEvent", eventPluginId: "acme.github", eventLocalId: "github-events",
            sourceSelectorId: "source-selector", sourceContractVersion: 1, observationTransport: "checkpointedPull",
            definitionEnvelope: "{}",
        } });
        const permission = {
            permissionId: "00000000-0000-4000-8000-000000000001",
            permissionDigest: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            trigger: { automationId: automation.id, triggerId: trigger.id, triggerRevision: trigger.revision },
        };
        await db.pluginWebhookRoute.update({ where: { id: fixture.route.id }, data: {
            privateBrokerCredential: {
                active: true,
                reference: {
                    v: 1, brokerId: "broker", homeId: "home", accountId: fixture.account.id,
                    endpoint: { routeId: fixture.route.id, endpointId: fixture.endpoint.id,
                        endpointRevision: fixture.endpoint.revision },
                    verifierEntryDigest: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
                },
                eventPermissions: [permission],
            },
        } });

        await expect(findActivePluginWebhookRouteV1(fixture.route.opaqueRouteId)).resolves.toMatchObject({
            eventPermissions: [{ permissionId: permission.permissionId, permissionDigest: permission.permissionDigest }],
        });
        await db.automation.update({ where: { id: automation.id }, data: { enabled: false } });
        await expect(findActivePluginWebhookRouteV1(fixture.route.opaqueRouteId)).resolves.not.toHaveProperty("eventPermissions");
        await db.automation.update({ where: { id: automation.id }, data: { enabled: true } });
        await db.automationTrigger.update({ where: { id: trigger.id }, data: { enabled: false } });
        await expect(findActivePluginWebhookRouteV1(fixture.route.opaqueRouteId)).resolves.not.toHaveProperty("eventPermissions");
    });

    it("reads only the selected installation's trigger permissions with two or twenty Accounts", async () => {
        const route = await db.pluginWebhookRoute.create({
            data: { id: "shared-trigger-route", opaqueRouteId: "shared-trigger-opaque",
                verifierKind: "github_hmac_sha256_v1", routingKind: "providerInstallation",
                operatorPluginId: "happier.github", operatorWebhookContributionId: "github-events" },
        });
        const digest = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        const endpointPermissions: Record<string, Array<{
            permissionId: string; permissionDigest: string;
            trigger: { automationId: string; triggerId: string; triggerRevision: number };
        }>> = {};
        const addInstallation = async (index: number) => {
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const installationId = String(index + 1);
            const endpoint = await db.pluginWebhookEndpoint.create({
                data: {
                    id: `wh_ep_${Buffer.alloc(16, index).toString("base64url")}`,
                    accountId: account.id, pluginId: "happier.github", webhookContributionId: "github-events",
                    handlerActionId: "handle-webhook", sourceInstanceId: `github-installation-${installationId}`,
                    ensureIdempotencyKey: `shared-trigger-idempotency-${installationId}`, ensureRequestFingerprint: digest,
                    setupKind: "githubSharedInstallationV1", routeId: route.id, routingKind: "providerInstallation",
                    providerInstallationId: installationId, targetMachineId: "machine-1",
                    targetMachineInstallationId: "installation-1", targetMaterializationId: "materialization-1",
                    targetPluginVersion: "1.0.0",
                },
            });
            const automation = await db.automation.create({ data: {
                accountId: account.id, name: "Webhook automation", templateCiphertext: "{}",
            } });
            const trigger = await db.automationTrigger.create({ data: {
                automationId: automation.id, kind: "pluginEvent", eventPluginId: "happier.github", eventLocalId: "github-events",
                sourceSelectorId: "source-selector", sourceContractVersion: 1, observationTransport: "checkpointedPull",
                definitionEnvelope: "{}",
            } });
            const permission = { permissionId: randomUUID(), permissionDigest: digest };
            endpointPermissions[endpoint.id] = [{
                ...permission, trigger: { automationId: automation.id, triggerId: trigger.id, triggerRevision: trigger.revision },
            }];
            return { permission, installationId };
        };
        const selected = await addInstallation(0);
        const measure = async () => {
            await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { privateBrokerCredential: {
                reference: { v: 1, brokerId: "broker", homeId: "home", operator: "github", entryDigest: digest },
                endpointPermissions,
            } } });
            sqlStatements = [];
            const active = await findActivePluginWebhookRouteV1(route.opaqueRouteId);
            expect(active?.sharedGithub).toBeDefined();
            expect(sqlStatements.filter(sql => /AutomationTrigger/i.test(sql))).toHaveLength(0);
            const endpoint = await resolveActivePluginWebhookEndpointV1({
                routeId: route.id, routingKind: "providerInstallation", providerInstallationId: selected.installationId,
            });
            if (!endpoint || !active?.sharedGithub) throw new Error("Missing shared GitHub installation");
            await expect(readEnabledSharedGitHubEndpointPermissionsV1(active.sharedGithub, endpoint))
                .resolves.toEqual([selected.permission]);
            return sqlStatements.filter(sql => /AutomationTrigger|PluginWebhookEndpoint/i.test(sql)).length;
        };
        await addInstallation(1);
        const readsForTwoAccounts = await measure();
        for (let index = 2; index < 20; index += 1) await addInstallation(index);
        expect(readsForTwoAccounts).toBeGreaterThan(0);
        expect(await measure()).toBe(readsForTwoAccounts);
    });

    it("switches off only triggers signed for the replaced route and batches the change", async () => {
        const oldReference = { v: 1 as const, homeId: "home", brokerId: "broker", operator: "github" as const,
            entryDigest: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" };
        const replacement = { ...oldReference, entryDigest: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA" };
        const unrelatedReference = { ...oldReference, entryDigest: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA" };
        const measure = async (count: number) => {
            const contribution = { pluginId: "happier.github", localId: "test-rotation-" + count };
            const opaqueRouteId = "shared-rotation-" + count;
            const verifierKind = "github_hmac_sha256_v1" as const;
            const route = await db.pluginWebhookRoute.create({
                data: { opaqueRouteId, verifierKind, routingKind: "providerInstallation", operatorPluginId: contribution.pluginId,
                    operatorWebhookContributionId: contribution.localId },
            });
            const unboundIds: string[] = [];
            const endpointPermissions = Object.fromEntries(await Promise.all(Array.from({ length: count }, async (_, index) => {
                const account = await db.account.create({ data: { encryptionMode: "plain" } });
                const endpoint = await db.pluginWebhookEndpoint.create({ data: {
                    id: "wh_ep_" + Buffer.alloc(16, count + index).toString("base64url"),
                    accountId: account.id, pluginId: contribution.pluginId, webhookContributionId: contribution.localId,
                    handlerActionId: "handle-webhook", sourceInstanceId: "source-" + index,
                    ensureIdempotencyKey: "signed-trigger-" + index, ensureRequestFingerprint: oldReference.entryDigest,
                    setupKind: "githubSharedInstallationV1", routeId: route.id, routingKind: "providerInstallation",
                    providerInstallationId: String(index + 1), targetMachineId: "machine", targetMachineInstallationId: "installation",
                    targetMaterializationId: "materialization", targetPluginVersion: "1.0.0",
                } });
                const workflow = await db.automation.create({ data: {
                    accountId: account.id, enabled: true, name: "Push workflow", templateCiphertext: "{}",
                } });
                const trigger = await db.automationTrigger.create({ data: {
                    automationId: workflow.id, enabled: true, kind: "pluginEvent", eventPluginId: contribution.pluginId,
                    eventLocalId: "github-events", sourceSelectorId: "repository", sourceContractVersion: 1, observationTransport: "durablePush",
                    observationStartsAt: new Date(),
                    webhookEndpointId: endpoint.id, definitionEnvelope: "{}",
                } });
                if (index === 0) {
                    const unrelated = await db.account.create({ data: { encryptionMode: "plain" } });
                    for (const accountId of [account.id, unrelated.id]) {
                        const local = await db.automation.create({ data: {
                            accountId, enabled: true, name: "Computer workflow", templateCiphertext: "{}",
                        } });
                        const computerTrigger = await db.automationTrigger.create({ data: {
                            automationId: local.id, enabled: true, kind: "pluginEvent", eventPluginId: contribution.pluginId,
                            eventLocalId: "github-events", sourceSelectorId: "computer", sourceContractVersion: 1,
                            observationTransport: "checkpointedPull", definitionEnvelope: "{}",
                        } });
                        unboundIds.push(computerTrigger.id);
                    }
                }
                return [endpoint.id, [{
                    permissionId: randomUUID(), permissionDigest: oldReference.entryDigest,
                    trigger: { automationId: workflow.id, triggerId: trigger.id, triggerRevision: trigger.revision },
                }]] as const;
            })));
            const privateBrokerCredential = { reference: oldReference, endpointPermissions };
            await db.pluginWebhookRoute.update({ where: { id: route.id }, data: { privateBrokerCredential } });
            const move = (prior: typeof oldReference) => inTx(tx => resolveSignedSharedWebhookRouteInTxV1(tx, {
                opaqueRouteId, contribution, verifierKind, sharedGithub: replacement, replacesSharedGithub: prior,
            }), { isolationLevel: "Serializable" });
            const boundIds = Object.values(endpointPermissions).flatMap(refs => refs.map(ref => ref.trigger.triggerId));
            await expect(move(unrelatedReference)).resolves.toBeNull();
            expect((await db.pluginWebhookRoute.findUniqueOrThrow({ where: { id: route.id } })).privateBrokerCredential)
                .toEqual(privateBrokerCredential);
            expect(await db.automationTrigger.count({ where: { id: { in: boundIds }, enabled: true } })).toBe(count);

            sqlStatements = [];
            await expect(move(oldReference)).resolves.toEqual({ id: route.id });
            const queries = sqlStatements.length;
            expect((await db.pluginWebhookRoute.findUniqueOrThrow({ where: { id: route.id } })).privateBrokerCredential)
                .toEqual({ reference: replacement });
            expect(await db.automationTrigger.count({ where: { id: { in: boundIds }, enabled: false } })).toBe(count);
            expect(await db.automationTrigger.count({ where: { enabled: true, id: { in: unboundIds } } })).toBe(2);
            const subjects = Object.values(endpointPermissions).flatMap(refs => refs.map(ref => ref.trigger.automationId));
            expect(await db.accountChange.count({ where: { kind: "automation", entityId: { in: subjects } } })).toBe(count);
            return queries;
        };
        const few = await measure(2);
        expect(few).toBeGreaterThan(0);
        expect(await measure(20)).toBe(few);
    });

    it("resolves a shared route only after exact verified installation lookup", async () => {
        const account = await db.account.create({
            data: { id: "account-shared", publicKey: null, encryptionMode: "plain" },
        });
        const route = await db.pluginWebhookRoute.create({
            data: {
                id: "route-shared",
                opaqueRouteId: "opaque-shared",
                verifierKind: "github_hmac_sha256_v1",
                routingKind: "providerInstallation",
                operatorPluginId: "happier.github",
                operatorWebhookContributionId: "github-events",
            },
        });
        const endpoint = await db.pluginWebhookEndpoint.create({
            data: {
                id: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
                accountId: account.id,
                pluginId: "happier.github",
                webhookContributionId: "github-events",
                handlerActionId: "handle-webhook",
                sourceInstanceId: "github-installation-123",
                ensureIdempotencyKey: "idempotency-shared-0001",
                ensureRequestFingerprint: "d".repeat(64),
                setupKind: "githubSharedInstallationV1",
                routeId: route.id,
                routingKind: "providerInstallation",
                providerInstallationId: "123",
                targetMachineId: "machine-1",
                targetMachineInstallationId: "installation-1",
                targetMaterializationId: "materialization-1",
                targetPluginVersion: "1.0.0",
            },
        });

        await expect(resolveActivePluginWebhookEndpointV1({
            routeId: route.id,
            routingKind: "providerInstallation",
        })).resolves.toBeNull();
        await expect(resolveActivePluginWebhookEndpointV1({
            routeId: route.id,
            routingKind: "providerInstallation",
            providerInstallationId: "999",
        })).resolves.toBeNull();
        await expect(resolveActivePluginWebhookEndpointV1({
            routeId: route.id,
            routingKind: "providerInstallation",
            providerInstallationId: "123",
        })).resolves.toMatchObject({ endpointId: endpoint.id, accountId: account.id });
    });

    it("keeps an exact Discord thread binding authoritative over its parent", async () => {
        const account = await db.account.create({ data: { id: "account-discord", publicKey: null, encryptionMode: "plain" } });
        const pluginId = "happier.channel.discord";
        const webhookContributionId = "discord/home-gateway";
        const route = await db.pluginWebhookRoute.create({
            data: {
                opaqueRouteId: "opaque-discord",
                verifierKind: DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1,
                routingKind: "providerInstallation",
                operatorPluginId: pluginId,
                operatorWebhookContributionId: webhookContributionId,
            },
        });
        const bind = (id: string, providerInstallationId: string) => db.pluginWebhookEndpoint.create({
            data: {
                id, providerInstallationId, accountId: account.id, pluginId, webhookContributionId,
                handlerActionId: "receive", sourceInstanceId: id, setupKind: DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1,
                routeId: route.id, routingKind: "providerInstallation", targetMachineId: "machine-1",
                targetMachineInstallationId: "installation-1", targetMaterializationId: "materialization-1",
                targetPluginVersion: "1.0.0",
            },
        });
        const parent = await bind("wh_ep_AAECAwQFBgcICQoLDA0ODw", "parent");
        const resolve = () => resolveActivePluginWebhookEndpointV1({
            routeId: route.id, routingKind: "providerInstallation",
            providerInstallationId: "child", providerParentInstallationId: "parent",
        });
        await expect(resolve()).resolves.toMatchObject({ endpointId: parent.id });
        const child = await bind("wh_ep_AAECAwQFBgcICQoLDA0ODA", "child");
        await expect(resolve()).resolves.toMatchObject({ endpointId: child.id });
        await db.pluginWebhookEndpoint.update({ where: { id: child.id }, data: { enabled: false } });
        await expect(resolve()).resolves.toBeNull();
    });

});
