import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginWebhookEndpointCheckCorrespondenceResultV1Schema, PluginWebhookRoutingPolicyV1Schema, PluginWebhookTelegramStatusNoticeBindingV1Schema, type PluginWebhookEndpointCheckCorrespondenceInputV1, type PluginWebhookEndpointCheckCorrespondenceResultV1, type PluginWebhookEndpointBindingV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import type { Tx } from "@/storage/inTx";

import { resolveCurrentPluginWebhookContributionTxV1 } from "./currentContribution";
import { resolveCurrentPluginWebhookTargetTxV1 } from "./currentTarget";
import { createPluginWebhookCheckIdDigestV1 } from "./checkIdDigest";
import { projectPluginWebhookEndpointBindingAvailabilityV1, projectPluginWebhookEndpointReadinessV1 } from "./endpointReadiness";
import { readPluginWebhookEndpointRoutingPolicyV1, readProviderInstallationBindingIdV1 } from "./routingKind";
import { formatPluginWebhookEndpointPublicUrlV1 } from "./endpointStore";
import { readPublicWebhookRoutingPolicyV1 } from "./sep3415SubscriptionMetadata";

const UNAVAILABLE = {
    kind: "unavailable",
    code: "endpoint_unavailable",
} as const satisfies PluginWebhookEndpointCheckCorrespondenceResultV1;

/** A supplied setup must match the consent and routing selected at endpoint creation. */
export function matchesPluginWebhookEndpointBindingV1(
    setup: PluginWebhookEndpointBindingV1 | undefined,
    stored: Readonly<{ telegramStatusNoticeBinding?: unknown; routingPolicy?: unknown }>,
    contribution: Readonly<{ pluginId: string; localId: string }>,
): boolean {
    if (!setup) return true;
    if (setup.kind === "accountEndpointV1") {
        const expectedNotice = setup.telegramStatusNoticeBinding;
        if (expectedNotice) {
            const notice = PluginWebhookTelegramStatusNoticeBindingV1Schema.safeParse(stored.telegramStatusNoticeBinding);
            if (!notice.success || !sameStrictJsonValue(notice.data, expectedNotice)) return false;
        } else if (stored.telegramStatusNoticeBinding !== null) {
            return false;
        }
    }

    const expectedPolicy = readPluginWebhookEndpointRoutingPolicyV1(setup);
    const storedPolicy = readPublicWebhookRoutingPolicyV1(contribution.pluginId, contribution.localId, stored.routingPolicy);
    if (expectedPolicy === undefined) {
        // These bindings delegate an omitted policy to the OAuth installation default.
        return storedPolicy == null || setup.kind === "slackSharedInstallationV1" || setup.kind === "discordSharedInstallationV1";
    }
    const policy = PluginWebhookRoutingPolicyV1Schema.safeParse(storedPolicy);
    if (!policy.success) return false;
    // A setup that lets the pairing message choose the chat names no chat, so every later step of it still corresponds.
    return expectedPolicy.kind === "telegramSenderPairingV1"
        ? policy.data.kind === expectedPolicy.kind || policy.data.kind === "telegramSenderAllowListV1"
        : sameStrictJsonValue(policy.data, expectedPolicy);
}

/**
 * The one predicate for "this endpoint row is the one that controller intent
 * names", independent of where the endpoint currently delivers.
 *
 * Correspondence and target convergence both need it and must never diverge on
 * it: correspondence adds the current-target predicates below, while
 * convergence deliberately omits them because the whole point of a move is
 * that the endpoint is not at the desired target yet. Keeping the shared facts
 * here is what stops a mutation from proving a weaker identity than a read.
 */
export function pluginWebhookEndpointControllerCorrespondenceWhereV1(params: Readonly<{
    accountId: string;
    webhookEndpointId: string;
    webhookContribution: Readonly<{ pluginId: string; localId: string }>;
    sourceInstanceId: string;
    setup?: PluginWebhookEndpointBindingV1 | undefined;
    contribution: Readonly<{ handlerActionLocalId: string | null; routingKind: string }>;
}>) {
    return {
        id: params.webhookEndpointId,
        accountId: params.accountId,
        pluginId: params.webhookContribution.pluginId,
        webhookContributionId: params.webhookContribution.localId,
        sourceInstanceId: params.sourceInstanceId,
        ...(params.setup === undefined ? {} : {
            setupKind: params.setup.kind,
            checkId: params.setup.kind === "capabilityUrlV1" ? params.setup.checkId : "",
            checkIdDigest: createPluginWebhookCheckIdDigestV1(params.setup.kind === "capabilityUrlV1" ? params.setup.checkId : ""),
            providerInstallationId: readProviderInstallationBindingIdV1(params.setup),
        }),
        handlerActionId: params.contribution.handlerActionLocalId,
        routingKind: params.contribution.routingKind,
    };
}

/**
 * Sole owner of generic webhook endpoint correspondence.
 *
 * It answers one bounded question inside the caller's transaction: does this
 * exact endpoint still correspond to the declared webhook contribution, the
 * claimed target materialization, the routing source instance, and the setup
 * identity it was ensured with — and is it actually ready to deliver? Both the
 * plugin-surface Action adapter and the present-user Automation durable-push
 * writer consume this owner, so there is no second correspondence
 * decision-maker. Caller authentication stays with each consumer's own
 * principal boundary; correspondence never derives it.
 *
 * Availability comes from the one endpoint binding projection rather than from
 * a query predicate, so a feature connection can never be attached to a
 * revoked, disabled, or no-longer-targetable binding. Whether the user has
 * finished configuring the provider is deliberately not part of this answer:
 * that is setup attention carried by `readiness`, and gating persistence on it
 * would both block first-time authoring behind a delivery that cannot arrive
 * before the Automation exists and, once written, outlive the credential it
 * was observed under.
 */
export async function checkCurrentPluginWebhookEndpointCorrespondenceTxV1(params: Readonly<{
    tx: Tx;
    serverIdentityId: string;
    accountId: string;
    input: Omit<PluginWebhookEndpointCheckCorrespondenceInputV1, "setup"> & Readonly<{
        setup?: PluginWebhookEndpointCheckCorrespondenceInputV1["setup"];
    }>;
    publicBaseUrl?: string;
}>): Promise<PluginWebhookEndpointCheckCorrespondenceResultV1> {
    const { tx, accountId, input } = params;
    try {
        const target = await resolveCurrentPluginWebhookTargetTxV1({
            tx,
            serverIdentityId: params.serverIdentityId,
            accountId,
            target: input.targetMaterialization,
        });
        if (!target) return UNAVAILABLE;
        const contribution = await resolveCurrentPluginWebhookContributionTxV1({
            tx,
            accountId,
            contribution: input.webhookContribution,
            target,
        });
        if (!contribution) return UNAVAILABLE;
        const endpoint = await tx.pluginWebhookEndpoint.findFirst({
            where: {
                ...pluginWebhookEndpointControllerCorrespondenceWhereV1({
                    accountId,
                    webhookEndpointId: input.webhookEndpointId,
                    webhookContribution: input.webhookContribution,
                    sourceInstanceId: input.sourceInstanceId,
                    setup: input.setup,
                    contribution,
                }),
                targetMachineId: input.targetMaterialization.machineId,
                targetMaterializationId: input.targetMaterialization.materializationId,
                targetMachineInstallationId: target.machineInstallationId,
                targetPluginVersion: target.pluginVersion,
            },
            select: {
                id: true,
                revision: true,
                enabled: true,
                revokedAt: true,
                providerConfirmedAt: true,
                telegramStatusNoticeBinding: input.setup?.kind === "accountEndpointV1",
                routingPolicy: true,
                route: { select: { enabled: true, revokedAt: true, opaqueRouteId: true } },
            },
        });
        if (!endpoint || !matchesPluginWebhookEndpointBindingV1(input.setup, endpoint, input.webhookContribution)) return UNAVAILABLE;
        const availability = projectPluginWebhookEndpointBindingAvailabilityV1({
            endpointEnabled: endpoint.enabled,
            endpointRevokedAt: endpoint.revokedAt,
            routeEnabled: endpoint.route.enabled,
            routeRevokedAt: endpoint.route.revokedAt,
            // The resolver above plus the frozen installation/version predicates
            // already proved this endpoint's exact target is claimable now.
            targetStatus: "current",
        });
        return PluginWebhookEndpointCheckCorrespondenceResultV1Schema.parse(availability === "available"
            ? {
                kind: "ready", webhookEndpointId: endpoint.id, revision: endpoint.revision,
                // The exact query above proves these nonsecret endpoint facts.
                // Returning them preserves the monitor's own binding checks
                // without granting it present-user endpoint administration.
                contribution: input.webhookContribution,
                targetMaterialization: input.targetMaterialization,
                sourceInstanceId: input.sourceInstanceId,
                ...(params.publicBaseUrl && input.includePublicUrl && input.setup?.kind === "accountEndpointV1"
                    ? { publicUrl: formatPluginWebhookEndpointPublicUrlV1(params.publicBaseUrl, endpoint.route.opaqueRouteId) }
                    : {}),
                ...(endpoint.revokedAt ? { revokedAt: endpoint.revokedAt.getTime() } : {}),
                readiness: projectPluginWebhookEndpointReadinessV1({
                    endpointEnabled: endpoint.enabled,
                    endpointRevokedAt: endpoint.revokedAt,
                    routeEnabled: endpoint.route.enabled,
                    routeRevokedAt: endpoint.route.revokedAt,
                    targetStatus: "current",
                    providerConfirmedAt: endpoint.providerConfirmedAt,
                    oneTimeCredentialDisclosureLost: false,
                    receiptOnly: input.setup?.kind === "capabilityUrlV1",
                }),
            }
            : UNAVAILABLE);
    } catch {
        return UNAVAILABLE;
    }
}
