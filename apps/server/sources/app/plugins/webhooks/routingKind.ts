import { timingSafeEqual } from "node:crypto";

import { TELEGRAM_UPDATES_WEBHOOK_VERIFIER } from "@happier-dev/plugins-channel-telegram/hosted";
import type { PluginWebhookDiscordInstallationScopeV1, PluginWebhookEndpointBindingV1, PluginWebhookEndpointSetupV1, PluginWebhookRoutingPolicyV1 } from "@happier-dev/protocol/plugins/webhooks/endpointV1";
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1, readPluginWebhookSenderPolicyKindV1, type PluginWebhookVerifierV1 } from "@happier-dev/protocol/plugins/contributions/webhooks";

import { createPluginWebhookIdentityFingerprintV1 } from "./checkIdDigest";
import type { VerifiedPluginWebhookSenderV1 } from "./verifiers/catalog";

/**
 * Sole owner of plugin webhook routing-kind decisions.
 *
 * `routeStore` and `endpointStore` previously each branched on
 * `routingKind` versus `setupKind` and installation presence. Those branches
 * are the same concept and must not drift into competing authorities, so they
 * delegate here. This module decides routing only; it never reads the
 * database, verifies signatures, or admits deliveries.
 */
export type PluginWebhookRoutingKindV1 = "accountEndpoint" | "providerInstallation";
export const DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1 = "discordSharedInstallationV1";

/** Installs of an app the Home runs itself require Always-On, and so do their deliveries. */
export function isHostedSharedAppWebhookSetupV1(setupKind: string | null): boolean {
    return setupKind === "githubSharedInstallationV1" || setupKind === "slackSharedInstallationV1" || setupKind === DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1;
}

export function isPluginWebhookRoutingPolicyCompatibleV1(params: Readonly<{
    verifierKind: PluginWebhookVerifierV1["kind"];
    routingPolicy: PluginWebhookRoutingPolicyV1 | undefined;
}>): boolean {
    const policy = params.routingPolicy?.kind;
    // Keep existing bindings readable so they can be managed and reconfigured.
    if (policy === undefined && params.verifierKind !== TELEGRAM_UPDATES_WEBHOOK_VERIFIER
        && params.verifierKind !== 'linear_hmac_sha256_v1') return true;
    // Telegram's chat is typed at setup or chosen by the pairing message; both rules end in the same allow-list.
    if (policy === "telegramSenderPairingV1") return params.verifierKind === TELEGRAM_UPDATES_WEBHOOK_VERIFIER;
    return policy === readPluginWebhookSenderPolicyKindV1(params.verifierKind);
}

/** The one private chat or thread a Telegram endpoint admits, or null while it still waits for its pairing message. */
export function readTelegramAdmittedChatV1(
    policy: PluginWebhookRoutingPolicyV1,
): Readonly<{ chatId: string; messageThreadId: string | null; allowedSenderIds: readonly string[] }> | null {
    if (policy.kind === "telegramSenderAllowListV1") return policy;
    if (policy.kind !== "telegramSenderPairingV1" || !("pairedChatId" in policy)) return null;
    // In a private chat the person has the chat's own id.
    return { chatId: policy.pairedChatId, messageThreadId: null, allowedSenderIds: [policy.pairedChatId] };
}

export type PluginWebhookPairedPolicyV1 = Extract<PluginWebhookRoutingPolicyV1, { pairedChatId: string }>;

/**
 * Decide a verified sender against the resolved binding before admitting delivery. `pairs` is the one message that
 * chooses a waiting Telegram endpoint's chat: admission stores its rule together with that delivery.
 */
export function decidePluginWebhookSenderV1(
    verifierKind: PluginWebhookVerifierV1["kind"],
    policy: PluginWebhookRoutingPolicyV1 | undefined,
    sender: VerifiedPluginWebhookSenderV1 | undefined,
    now: Date,
): Readonly<{ kind: "allowed" | "refused" }> | Readonly<{ kind: "pairs"; policy: PluginWebhookPairedPolicyV1 }> {
    if (policy?.kind === "telegramSenderPairingV1" && !("pairedChatId" in policy)) {
        if (sender?.kind !== "telegramSenderAllowListV1" || !sender.pairingCodeDigest || !policy.code
            || now.getTime() >= policy.code.expiresAtMs
            || !timingSafeEqual(Buffer.from(sender.pairingCodeDigest), Buffer.from(policy.code.digest))) return { kind: "refused" };
        return { kind: "pairs", policy: { kind: policy.kind, pairedChatId: sender.chatId } };
    }
    return { kind: isSenderListed(verifierKind, policy, sender) ? "allowed" : "refused" };
}

function isSenderListed(
    verifierKind: PluginWebhookVerifierV1["kind"],
    policy: PluginWebhookRoutingPolicyV1 | undefined,
    sender: VerifiedPluginWebhookSenderV1 | undefined,
): boolean {
    if (!policy) return readPluginWebhookSenderPolicyKindV1(verifierKind) === undefined;
    if (!sender) return false;
    if (sender.kind === "telegramSenderAllowListV1") {
        const admitted = readTelegramAdmittedChatV1(policy);
        return admitted !== null && admitted.allowedSenderIds.includes(sender.senderId)
            && sender.chatId === admitted.chatId && sender.messageThreadId === admitted.messageThreadId;
    }
    if (sender.kind !== policy.kind) return false;
    if (policy.kind === 'emailSenderAllowListV1') {
        const senderId = sender.senderId.toLowerCase();
        return policy.allowedSenderIds.some(allowedSenderId => allowedSenderId.toLowerCase() === senderId);
    }
    return policy.allowedSenderIds.includes(sender.senderId);
}

export function readPluginWebhookEndpointRoutingPolicyV1(setup: PluginWebhookEndpointBindingV1 | PluginWebhookEndpointSetupV1 | undefined) {
    return setup && 'routingPolicy' in setup ? setup.routingPolicy : undefined;
}

export function isPluginWebhookRoutingKindV1(value: unknown): value is PluginWebhookRoutingKindV1 {
    return value === "accountEndpoint" || value === "providerInstallation";
}

/**
 * Whether this routing kind requires a verified provider installation id
 * before an endpoint can be resolved. Account endpoints route by opaque route
 * id alone; shared-installation routes additionally bind the exact
 * installation.
 */
export function requiresProviderInstallationIdV1(routingKind: PluginWebhookRoutingKindV1): boolean {
    return routingKind === "providerInstallation";
}

export function slackProviderInstallationIdV1(teamId: string, appId: string): string {
    return createPluginWebhookIdentityFingerprintV1([teamId, appId]);
}

export function discordProviderInstallationIdV1(applicationId: string, scope: PluginWebhookDiscordInstallationScopeV1): string {
    return createPluginWebhookIdentityFingerprintV1(scope.kind === "guildChannel"
        ? [applicationId, scope.kind, scope.guildId, scope.channelId, scope.guildJoinedAtMs]
        : [applicationId, scope.kind, scope.userId]);
}

export function readProviderInstallationBindingIdV1(binding: PluginWebhookEndpointBindingV1): string | null {
    if (binding.kind === "githubSharedInstallationV1") return binding.installationId;
    if (binding.kind === "slackSharedInstallationV1") return slackProviderInstallationIdV1(binding.teamId, binding.appId);
    if (binding.kind === DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1) return discordProviderInstallationIdV1(binding.applicationId, binding.scope);
    return null;
}

export function readProviderInstallationSetupV1(setup: PluginWebhookEndpointSetupV1) {
    if (!("installationAuthorizationRef" in setup)) return null;
    const installationId = readProviderInstallationBindingIdV1(setup);
    return installationId === null ? null : { installationId, authorizationRef: setup.installationAuthorizationRef };
}

/**
 * Whether a persisted endpoint setup belongs to a routing kind. Account
 * endpoints use `accountEndpointV1` with no installation; shared-installation
 * endpoints use a provider-specific setup with exactly one installation.
 */
export function isEndpointSetupCompatibleWithRoutingKindV1(params: Readonly<{
    routingKind: PluginWebhookRoutingKindV1;
    setupKind: string | null;
    providerInstallationId: string | null;
}>): boolean {
    if (params.routingKind === "accountEndpoint") {
        return (params.setupKind === "accountEndpointV1" || params.setupKind === "capabilityUrlV1") && params.providerInstallationId === null;
    }
    return (params.setupKind === "githubSharedInstallationV1" || params.setupKind === "slackSharedInstallationV1"
        || params.setupKind === DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1)
        && params.providerInstallationId !== null;
}

/**
 * Whether a contribution setup kind may create/own this routing kind.
 * Endpoint creation (`endpointStore.ensure`) and ingest resolution share this
 * rule so a plugin cannot mint an account endpoint for a shared-installation
 * contribution or vice versa.
 */
export function isContributionSetupCompatibleWithRoutingKindV1(params: Readonly<{
    contributionRoutingKind: PluginWebhookRoutingKindV1;
    verifierKind: PluginWebhookVerifierV1["kind"];
    setupKind: string;
}>): boolean {
    if (params.setupKind === "accountEndpointV1" || params.setupKind === "capabilityUrlV1") return params.contributionRoutingKind === "accountEndpoint";
    if (params.setupKind === "githubSharedInstallationV1") {
        return params.contributionRoutingKind === "providerInstallation" && params.verifierKind === "github_hmac_sha256_v1";
    }
    if (params.setupKind === "slackSharedInstallationV1") {
        return params.contributionRoutingKind === "providerInstallation" && params.verifierKind === "slack_events_hmac_v1";
    }
    if (params.setupKind === DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1) {
        return params.contributionRoutingKind === "providerInstallation" && params.verifierKind === DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1;
    }
    return false;
}
