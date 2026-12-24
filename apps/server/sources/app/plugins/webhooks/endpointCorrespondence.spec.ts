import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    readTarget: vi.fn(),
    readContribution: vi.fn(),
    endpointFindFirst: vi.fn(),
}));

vi.mock("./currentTarget", () => ({
    resolveCurrentPluginWebhookTargetTxV1: mocks.readTarget,
}));
vi.mock("./currentContribution", () => ({
    resolveCurrentPluginWebhookContributionTxV1: mocks.readContribution,
}));

import { checkCurrentPluginWebhookEndpointCorrespondenceTxV1 } from "./endpointCorrespondence";

const endpointId = "wh_ep_AAECAwQFBgcICQoLDA0ODw";
const contribution = { pluginId: "acme.github", localId: "issues" } as const;
const target = {
    machineId: "machine-1",
    materializationId: "materialization-1",
    pluginId: "acme.github",
} as const;

function tx() {
    return {
        pluginWebhookEndpoint: { findFirst: mocks.endpointFindFirst },
    } as never;
}

function endpointRow(overrides: Record<string, unknown> = {}) {
    return {
        id: endpointId,
        revision: 2,
        enabled: true,
        revokedAt: null,
        providerConfirmedAt: new Date("2026-08-23T00:00:00.000Z"),
        telegramStatusNoticeBinding: null,
        route: { enabled: true, revokedAt: null },
        ...overrides,
    };
}

const accountEndpointInput = {
    webhookEndpointId: endpointId,
    webhookContribution: contribution,
    targetMaterialization: target,
    sourceInstanceId: "source-1",
    setup: { kind: "accountEndpointV1", credential: "serverGenerated" },
} as const;

describe("plugin webhook endpoint correspondence", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.readTarget.mockImplementation(async ({ target: requestedTarget }: {
            target: typeof target;
        }) => ({
            materialization: requestedTarget,
            machineInstallationId: "install-2",
            pluginVersion: "1.0.0",
        }));
        mocks.readContribution.mockResolvedValue({
            pluginId: contribution.pluginId,
            localId: contribution.localId,
            handlerActionLocalId: "receive",
            verifierKind: "github_hmac_sha256_v1",
            routingKind: "accountEndpoint",
        });
        mocks.endpointFindFirst.mockResolvedValue(endpointRow());
    });

    it.each([
        [{ kind: "telegramSenderPairingV1" }, "ready"],
        [{ kind: "telegramSenderPairingV1", code: { digest: "A".repeat(43), expiresAtMs: 1 } }, "ready"],
        [{ kind: "telegramSenderPairingV1", pairedChatId: "42" }, "ready"],
        [{ kind: "telegramSenderAllowListV1", chatId: "42", messageThreadId: null, allowedSenderIds: ["42"] }, "ready"],
        [{ kind: "emailSenderAllowListV1", allowedSenderIds: ["person@example.test"] }, "unavailable"],
    ] as const)("keeps an endpoint set up for pairing corresponding through its steps, but no other rule: %j", async (routingPolicy, kind) => {
        mocks.readContribution.mockResolvedValue({ pluginId: contribution.pluginId, localId: contribution.localId,
            handlerActionLocalId: "receive", verifierKind: "telegram_secret_token_v1", routingKind: "accountEndpoint" });
        mocks.endpointFindFirst.mockResolvedValue(endpointRow({ routingPolicy }));
        await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
            tx: tx(), serverIdentityId: "server-1", accountId: "account-1",
            input: { ...accountEndpointInput, setup: { ...accountEndpointInput.setup, routingPolicy: { kind: "telegramSenderPairingV1" } } },
        })).resolves.toMatchObject({ kind });
    });

    it("reports the current endpoint revision when every authorizing fact still corresponds", async () => {
        await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
            tx: tx(),
            serverIdentityId: "server-1",
            accountId: "account-1",
            input: accountEndpointInput,
        })).resolves.toEqual({ kind: "ready", webhookEndpointId: endpointId, revision: 2, readiness: "ready",
            contribution, targetMaterialization: target, sourceInstanceId: "source-1" });
        expect(mocks.endpointFindFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: endpointId,
                accountId: "account-1",
                sourceInstanceId: "source-1",
                setupKind: "accountEndpointV1",
                providerInstallationId: null,
                targetMachineInstallationId: "install-2",
                targetPluginVersion: "1.0.0",
                handlerActionId: "receive",
                routingKind: "accountEndpoint",
            }),
        }));
    });

    it("returns one bounded unavailable result when any claimed fact is not the endpoint's", async () => {
        // The stub answers the query instead of a call count, so dropping any
        // one of these facts from the correspondence query fails this test.
        mocks.endpointFindFirst.mockImplementation(async (query: Readonly<{
            where: Readonly<{
                targetMachineId?: string;
                targetMaterializationId?: string;
                sourceInstanceId?: string;
                webhookContributionId?: string;
            }>;
        }>) => (
            query.where.targetMachineId === target.machineId
                && query.where.targetMaterializationId === target.materializationId
                && query.where.sourceInstanceId === accountEndpointInput.sourceInstanceId
                && query.where.webhookContributionId === contribution.localId
                ? endpointRow()
                : null
        ));

        await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
            tx: tx(),
            serverIdentityId: "server-1",
            accountId: "account-1",
            input: accountEndpointInput,
        })).resolves.toMatchObject({ kind: "ready" });

        for (const mismatch of [
            { targetMaterialization: { ...target, machineId: "wrong-machine" } },
            { targetMaterialization: { ...target, materializationId: "wrong-materialization" } },
            { sourceInstanceId: "source-2" },
            { webhookContribution: { ...contribution, localId: "other-webhook" } },
        ]) {
            await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
                tx: tx(),
                serverIdentityId: "server-1",
                accountId: "account-1",
                input: { ...accountEndpointInput, ...mismatch },
            })).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
        }
    });

    it("refuses correspondence once the target or contribution is no longer current", async () => {
        mocks.readTarget.mockResolvedValueOnce(null);
        await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
            tx: tx(),
            serverIdentityId: "server-1",
            accountId: "account-1",
            input: accountEndpointInput,
        })).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
        expect(mocks.endpointFindFirst).not.toHaveBeenCalled();

        mocks.readContribution.mockResolvedValueOnce(null);
        await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
            tx: tx(),
            serverIdentityId: "server-1",
            accountId: "account-1",
            input: accountEndpointInput,
        })).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
        expect(mocks.endpointFindFirst).not.toHaveBeenCalled();
    });

    it("attaches a corresponding endpoint the provider has not confirmed yet", async () => {
        // Provider confirmation is setup attention, not persistence
        // correspondence: a freshly ensured endpoint must be attachable before
        // any provider delivery exists, otherwise first-time authoring
        // dead-ends on an external side effect it cannot perform yet.
        mocks.endpointFindFirst.mockResolvedValue(endpointRow({ providerConfirmedAt: null }));

        await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
            tx: tx(),
            serverIdentityId: "server-1",
            accountId: "account-1",
            input: accountEndpointInput,
        })).resolves.toEqual({ kind: "ready", webhookEndpointId: endpointId, revision: 2, readiness: "providerConfirmationRequired",
            contribution, targetMaterialization: target, sourceInstanceId: "source-1" });
    });

    it("derives attachment from the one binding-availability projection, not a query predicate", async () => {
        // Each of these projects to an unavailable binding, so a
        // correspondence owner that only matched identity would attach a
        // feature connection to a binding that cannot deliver.
        for (const unready of [
            { enabled: false },
            { revokedAt: new Date("2026-08-23T00:00:00.000Z") },
            { route: { enabled: false, revokedAt: null } },
            { route: { enabled: true, revokedAt: new Date("2026-08-23T00:00:00.000Z") } },
        ]) {
            mocks.endpointFindFirst.mockResolvedValue(endpointRow(unready));
            await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
                tx: tx(),
                serverIdentityId: "server-1",
                accountId: "account-1",
                input: accountEndpointInput,
            })).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
        }
    });

    it("requires the final shared-installation setup identity to match the ensured endpoint", async () => {
        mocks.readContribution.mockResolvedValue({
            pluginId: contribution.pluginId,
            localId: contribution.localId,
            handlerActionLocalId: "receive",
            verifierKind: "github_hmac_sha256_v1",
            routingKind: "providerInstallation",
        });
        mocks.endpointFindFirst.mockImplementation(async (input: Readonly<{
            where: Readonly<{ setupKind?: string; providerInstallationId?: string | null }>;
        }>) => (
            input.where.setupKind === "githubSharedInstallationV1"
                && input.where.providerInstallationId === "123"
                ? endpointRow()
                : null
        ));

        await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
            tx: tx(),
            serverIdentityId: "server-1",
            accountId: "account-1",
            input: {
                ...accountEndpointInput,
                setup: {
                    kind: "githubSharedInstallationV1",
                    installationId: "123",
                },
            },
        })).resolves.toMatchObject({ kind: "ready" });
        await expect(checkCurrentPluginWebhookEndpointCorrespondenceTxV1({
            tx: tx(),
            serverIdentityId: "server-1",
            accountId: "account-1",
            input: {
                ...accountEndpointInput,
                setup: {
                    kind: "githubSharedInstallationV1",
                    installationId: "456",
                },
            },
        })).resolves.toEqual({ kind: "unavailable", code: "endpoint_unavailable" });
    });
});
