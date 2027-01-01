import { isManagedPowerAsleepV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { BrokerWebhookVerifierSettingsV1Schema, StoredPrivateWebhookBindingV1Schema, StoredSharedGitHubWebhookBindingV1Schema, type SharedGitHubWebhookVerifierReferenceV1,
    type StoredPrivateWebhookReferenceV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import type { Prisma } from "@prisma/client";
import type { PluginMachineMaterializationRefV1 } from '@happier-dev/protocol/plugins/availability/materializationRefV1';
import { PluginWebhookTelegramStatusNoticeBindingV1Schema, type PluginWebhookDeliveryMovePendingResultV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PLUGIN_WEBHOOK_MAX_STORED_ENVELOPE_BYTES_V1 } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';

import { ensureAutomationEventCatalogStateTx } from "@/app/automations/automationEnabledTransition";
import { publishAutomationSourceStatusChangeTx } from "@/app/automations/automationChangePublisher";
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { readAccountSealRecipientInTx, type AccountSealRecipient } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { accountSealRecipientFingerprint } from "@/app/encryption/sealToAccountRecipient";
import { resolveCurrentClaimablePluginMachineMaterializationTx } from "@/app/plugins/availability/claimableMaterializations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { isPrismaErrorCode } from "@/storage/db";
import { afterTx, inTx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";

import {
    PLUGIN_WEBHOOK_ACCOUNT_TERMINAL_ROWS_V1,
    PLUGIN_WEBHOOK_MAX_QUEUED_AGE_MS_V1,
    PLUGIN_WEBHOOK_SUCCESS_METADATA_RETENTION_MS_V1,
    resolvePluginWebhookDeliveryQuotaRejectionV1,
} from "./policy";
import { markPluginWebhookAccountChangedInTxV1 } from "./accountChange";
import { publishManagedWebhookDeliveryWakeInTx } from "@/app/machines/managed/managedWake";
import { admitWebhookDeliveryInTx } from "@/app/plans/accountPlanEntitlement";
import { HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND, isHostedSharedAppWebhookSetupV1, type PluginWebhookPairedPolicyV1 } from "./routingKind";
import { activePluginWebhookEndpointWithRouteWhereV1 } from "./routeStore";
import { PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1 } from "./verifiers/catalog";
import type { PluginWebhookStoredEnvelopeReadyV1 } from "./storedEnvelope";
import { writeSep3415ReplayCursorTx, writeSep3415WebhookControlTx, type Sep3415WebhookControl } from "./sep3415SubscriptionMetadata";
import type { PluginWebhookCommittedDeliveryWakeV1 } from "./wake";
import type { PluginWebhookHostedStatusNoticeJob } from "./hostedTelegramStatusNotice";
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1, type PluginWebhookVerifierV1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

const TERMINAL_COMPACTION_BATCH_V1 = 500;
// Reserve the public response/error path; this never extends ingress custody.
const WEBHOOK_INGRESS_TRANSACTION_SETTLEMENT_RESERVE_MS_V1 = 1_000;
const UTF8_ENCODER = new TextEncoder();
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });

function resolveWebhookDeliveryTransactionDeadlineAtMsV1(
    deadlineAtMs: number | undefined,
): number | undefined {
    if (deadlineAtMs === undefined) return undefined;
    if (!Number.isSafeInteger(deadlineAtMs)) {
        throw new TypeError("Plugin webhook ingress deadline must be a safe integer timestamp");
    }
    return deadlineAtMs - WEBHOOK_INGRESS_TRANSACTION_SETTLEMENT_RESERVE_MS_V1;
}

function decodeMoveCursorV1(cursor: string | undefined): string | null {
    if (cursor === undefined) return null;
    if (!cursor.startsWith("wh_move_")) throw new TypeError("Invalid plugin webhook move cursor");
    try {
        const value = UTF8_FATAL_DECODER.decode(
            decodeBase64(cursor.slice("wh_move_".length), "base64url"),
        );
        if (value.length === 0) throw new Error("empty cursor");
        return value;
    } catch {
        throw new TypeError("Invalid plugin webhook move cursor");
    }
}

function encodeMoveCursorV1(deliveryId: string): string {
    return `wh_move_${encodeBase64(UTF8_ENCODER.encode(deliveryId), "base64url")}`;
}

export async function movePendingPluginWebhookDeliveriesV1(params: Readonly<{
    accountId: string;
    webhookEndpointId: string;
    endpointRevision: number;
    targetMaterialization: PluginMachineMaterializationRefV1;
    cursor?: string;
    pageSize?: number;
}>): Promise<PluginWebhookDeliveryMovePendingResultV1> {
    const pageSize = params.pageSize ?? 500;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
        throw new TypeError("Plugin webhook move page size must be an integer from 1 through 500");
    }
    const afterId = decodeMoveCursorV1(params.cursor);
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);
    return await inTx(async (tx) => {
        const endpoint = await tx.pluginWebhookEndpoint.findFirst({
            where: { id: params.webhookEndpointId, accountId: params.accountId },
            select: {
                id: true,
                accountId: true,
                pluginId: true,
                revision: true,
                enabled: true,
                revokedAt: true,
                targetMachineId: true,
                targetMachineInstallationId: true,
                targetMaterializationId: true,
                targetPluginVersion: true,
            },
        });
        if (
            !endpoint
            || !endpoint.enabled
            || endpoint.revokedAt !== null
            || endpoint.pluginId === null
            || endpoint.targetMachineId === null
            || endpoint.targetMachineInstallationId === null
            || endpoint.targetMaterializationId === null
            || endpoint.targetPluginVersion === null
        ) return { kind: "unavailable" };
        if (endpoint.revision !== params.endpointRevision) return { kind: "revisionConflict" };
        if (endpoint.pluginId !== params.targetMaterialization.pluginId) return { kind: "incompatible" };
        if (
            endpoint.targetMachineId !== params.targetMaterialization.machineId
            || endpoint.targetMaterializationId !== params.targetMaterialization.materializationId
        ) return { kind: "targetMismatch" };
        const current = await resolveCurrentClaimablePluginMachineMaterializationTx({
            tx,
            accountId: params.accountId,
            serverIdentityId,
            machineId: endpoint.targetMachineId,
            machineInstallationId: endpoint.targetMachineInstallationId,
            materializationId: endpoint.targetMaterializationId,
            pluginId: endpoint.pluginId,
            version: endpoint.targetPluginVersion,
            requiredMachineOperationCapability: "pluginWebhookClaim",
        });
        if (current.kind !== "current") return { kind: "unavailable" };

        // Eligibility is "frozen somewhere other than where this endpoint now
        // delivers", not "frozen at the immediately previous target". An
        // endpoint that moved A -> B -> C still owns rows frozen to A, and
        // claim will never grant them because it only offers work whose exact
        // frozen target is currently claimable. Selecting by the recorded
        // predecessor alone would leave those rows with no operation able to
        // reach them.
        const currentTargetWhere = {
            targetMachineId: endpoint.targetMachineId,
            targetMachineInstallationId: endpoint.targetMachineInstallationId,
            targetMaterializationId: endpoint.targetMaterializationId,
            targetPluginId: endpoint.pluginId,
            targetPluginVersion: endpoint.targetPluginVersion,
        } as const;
        const scanned = await tx.pluginWebhookDelivery.findMany({
            where: {
                endpointId: endpoint.id,
                accountId: params.accountId,
                state: { in: ["queued", "claimed", "dead_letter"] },
                payloadBytes: { gt: 0n },
                NOT: currentTargetWhere,
                ...(afterId ? { id: { gt: afterId } } : {}),
            },
            orderBy: { id: "asc" },
            take: pageSize + 1,
            select: { id: true, state: true, revision: true },
        });
        const page = scanned.slice(0, pageSize);
        const movableIds: string[] = [];
        let skippedClaimed = 0;
        for (const row of page) {
            if (row.state === "claimed") {
                skippedClaimed += 1;
                continue;
            }
            movableIds.push(row.id);
        }
        let moved = 0;
        if (movableIds.length > 0) {
            // Same difference predicate as the scan inside the Serializable tx:
            // all movable rows on this page share the same target update.
            for (const idChunk of portableQueryChunks({ values: movableIds, bindingsPerValue: 1, fixedBindings: 16 })) {
                const updated = await tx.pluginWebhookDelivery.updateMany({
                    where: {
                        id: { in: [...idChunk] },
                        endpointId: endpoint.id,
                        state: { in: ["queued", "dead_letter"] },
                        payloadBytes: { gt: 0n },
                        NOT: currentTargetWhere,
                    },
                    data: { ...currentTargetWhere,
                        revision: { increment: 1 } },
                });
                moved += updated.count;
            }
        }
        if (moved > 0) {
            await markPluginWebhookAccountChangedInTxV1(tx, {
                accountId: params.accountId,
                pluginId: endpoint.pluginId,
            });
        }
        const hasMore = scanned.length > pageSize;
        return {
            moved,
            skippedClaimed,
            nextCursor: hasMore && page.length > 0 ? encodeMoveCursorV1(page[page.length - 1]!.id) : null,
            done: !hasMore,
        };
    }, { /* Webhook endpoint and credential authority precedes admission or movement fencing. */ isolationLevel: "Serializable" });
}

/** Under the content fence the stored envelope must still target the exact recipient the Account admits. */
function storedEnvelopeTargetsRecipient(stored: PluginWebhookStoredEnvelopeReadyV1, recipient: AccountSealRecipient): boolean {
    if (recipient.kind === "unavailable") return false;
    if (recipient.kind === "plain") return stored.encryption.mode === "plain" && stored.envelope.t === "plain";
    return stored.encryption.mode === "e2ee"
        && stored.envelope.t === (recipient.kind === "legacy" ? "encrypted" : "encrypted-other")
        && stored.encryption.contentKeyFingerprint === accountSealRecipientFingerprint(recipient);
}

async function confirmPluginWebhookEndpointForAuthenticatedDeliveryInTx(
    tx: Prisma.TransactionClient,
    params: Readonly<{
        endpointId: string;
        providerConfirmedAt: Date | null;
        providerRepositoryHookId: string | null;
        githubHookId?: string;
        accountId: string;
        credentialIsCurrent: boolean;
        now: Date;
    }>,
): Promise<boolean> {
    if (
        params.providerConfirmedAt !== null
        || !params.credentialIsCurrent
    ) return false;
    const pendingAttachment = {
        automation: { accountId: params.accountId, deletedAt: null },
        kind: "pluginEvent" as const,
        deletedAt: null,
        observationTransport: "checkpointedPull" as const,
        webhookEndpointId: params.endpointId,
    };
    if (params.providerRepositoryHookId !== null) {
        if (params.githubHookId !== params.providerRepositoryHookId) return false;
    } else if (await tx.automationTrigger.findFirst({ where: pendingAttachment, select: { id: true } })) {
        // A push trigger is still waiting for a conclusive registration response.
        return false;
    }
    const confirmed = await tx.pluginWebhookEndpoint.updateMany({
        where: { id: params.endpointId, providerConfirmedAt: null,
            providerRepositoryHookId: params.providerRepositoryHookId },
        data: { providerConfirmedAt: params.now },
    });
    if (confirmed.count !== 1) return false;
    if (params.providerRepositoryHookId === null) return true;
    const promoted = await tx.automationTrigger.updateMany({
        where: pendingAttachment,
        data: { observationTransport: "durablePush",
            // Existing durable push accepts times strictly after this boundary.
            // Include the signed delivery that changes the transport.
            observationStartsAt: new Date(params.now.getTime() - 1),
            watcherMachineId: null, watcherMachineInstallationId: null,
            watcherPluginId: null, watcherMaterializationId: null },
    });
    if (promoted.count > 0) await ensureAutomationEventCatalogStateTx({
        tx, accountId: params.accountId, projectionChanged: true,
    });
    return true;
}

function resolveVerifiedWebhookCredential(params: Readonly<{
    endpoint: {
        accountId: string;
        id: string;
        revision: number;
        setupKind?: string | null;
        route: {
            privateBrokerCredential: unknown;
            currentCredential: { credentialVersionId: string } | null;
            previousCredential: { credentialVersionId: string; state: string; acceptUntil: Date | null } | null;
        };
    };
    verifierKind: PluginWebhookVerifierV1['kind'];
    credentialVersionId?: string;
    privateCredential?: StoredPrivateWebhookReferenceV1;
    sharedGithubVerifier?: SharedGitHubWebhookVerifierReferenceV1;
    now: Date;
}>): Readonly<{ current: boolean }> | null {
    const { endpoint, credentialVersionId, privateCredential } = params;
    const { privateBrokerCredential, currentCredential, previousCredential } = endpoint.route;
    if (params.sharedGithubVerifier) {
        const shared = StoredSharedGitHubWebhookBindingV1Schema.safeParse(privateBrokerCredential).data;
        return shared && createCanonicalJsonSigningInput(shared.reference) === createCanonicalJsonSigningInput(params.sharedGithubVerifier)
            ? { current: true } : null;
    }
    if (privateBrokerCredential !== null) {
        const stored = StoredPrivateWebhookBindingV1Schema.safeParse(privateBrokerCredential);
        const pin = privateCredential && ('endpoint' in privateCredential ? privateCredential.endpoint : privateCredential);
        if (!stored.success || !stored.data.active || !privateCredential || !pin
            || (endpoint.setupKind === HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND && !stored.data.repositoryRegistration?.confirmed)
            || privateCredential.accountId !== endpoint.accountId || pin.endpointId !== endpoint.id
            || createCanonicalJsonSigningInput(privateCredential) !== createCanonicalJsonSigningInput(stored.data.reference)) return null;
        const pinSettings = BrokerWebhookVerifierSettingsV1Schema.safeParse(stored.data.signedVerifierEntry?.entry.settings.webhookVerifier).data;
        if (pinSettings?.homeToken && (!credentialVersionId || currentCredential?.credentialVersionId !== credentialVersionId)) return null;
        return { current: true };
    }
    if (privateCredential) return null;
    if (params.verifierKind === "capabilityUrl_v1" || params.verifierKind === DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1) {
        return credentialVersionId === undefined ? { current: params.verifierKind === "capabilityUrl_v1" } : null;
    }
    if (credentialVersionId === undefined) return null;
    if (currentCredential?.credentialVersionId === credentialVersionId) return { current: true };
    return previousCredential?.credentialVersionId === credentialVersionId && previousCredential.state === "previous"
        && previousCredential.acceptUntil !== null && previousCredential.acceptUntil.getTime() > params.now.getTime()
        ? { current: false } : null;
}

async function compactExpiredTerminalWebhookRowsInTx(
    tx: Prisma.TransactionClient,
    accountId: string,
    now: Date,
): Promise<number> {
    const expired = await tx.pluginWebhookDelivery.findMany({
        where: {
            accountId, state: { in: ["succeeded", "dead_letter", "discarded"] }, payloadBytes: 0n,
            metadataDeleteAt: { lte: now },
        },
        orderBy: [{ metadataDeleteAt: "asc" }, { id: "asc" }],
        take: TERMINAL_COMPACTION_BATCH_V1,
        select: { id: true },
    });
    let compacted = 0;
    for (const idChunk of portableQueryChunks({ values: expired.map(row => row.id), bindingsPerValue: 1 })) {
        compacted += (await tx.pluginWebhookDelivery.deleteMany({ where: { id: { in: [...idChunk] } } })).count;
    }
    return compacted;
}

/** Commit the content-free receipt result and publish its existing managed wake together. */
export async function publishVerifiedEmailDeliveryWake(input: Readonly<{
    accountId: string;
    deliveryId: string;
    endpointId: string;
    endpointRevision: number;
    machineId: string;
    deadlineAtMs?: number;
    signal?: AbortSignal;
}>): Promise<void> {
    const verifierKind = PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1;
    await inTx(async tx => {
        const updated = await tx.pluginWebhookDelivery.updateMany({
            where: {
                id: input.deliveryId, accountId: input.accountId, endpointId: input.endpointId,
                targetMachineId: input.machineId, verifierKind, emailSenderVerifiedForWake: false, state: "queued",
                endpoint: { ...activePluginWebhookEndpointWithRouteWhereV1, revision: input.endpointRevision },
            },
            data: { emailSenderVerifiedForWake: true },
        });
        if (updated.count !== 1) return;
        await publishManagedWebhookDeliveryWakeInTx(tx, { ...input, verifierKind, emailSenderVerifiedForWake: true });
    }, {
        isolationLevel: "Serializable",
        deadlineAtMs: resolveWebhookDeliveryTransactionDeadlineAtMsV1(input.deadlineAtMs),
        signal: input.signal,
    });
}

export async function admitPluginWebhookDeliveryV1(params: Readonly<{
    endpointId: string;
    expectedEndpointRevision: number;
    routeId: string;
    verifierKind: PluginWebhookVerifierV1['kind'];
    /** The exact credential version whose secret verified this delivery. */
    credentialVersionId?: string;
    privateCredential?: StoredPrivateWebhookReferenceV1;
    sharedGithubVerifier?: SharedGitHubWebhookVerifierReferenceV1;
    githubHookId?: string;
    providerDeliveryId?: string;
    /** The rule this delivery's pairing code earns its sender; stored with the delivery or not at all. */
    pairedPolicy?: PluginWebhookPairedPolicyV1;
    /** Cursor from the verified SEP-3415 event envelope, when sealed for Machine delivery. */
    sep3415ReplayCursor?: string;
    deliveryIdentityDigest: string;
    now?: Date;
    deadlineAtMs?: number;
    signal?: AbortSignal;
    onCommittedWake?: (wake: PluginWebhookCommittedDeliveryWakeV1) => void;
}> & (
    | Readonly<{ stored: PluginWebhookStoredEnvelopeReadyV1; sep3415Control?: never }>
    | Readonly<{
        stored?: never;
        verifierKind: "standard_webhooks_v1";
        sep3415Control: Readonly<{ subscriptionId: string; control: Sep3415WebhookControl }>;
    }>
)): Promise<
    | Readonly<{ kind: "admitted"; deliveryId: string; hostedStatusNotice?: PluginWebhookHostedStatusNoticeJob }>
    | Readonly<{ kind: "duplicate"; deliveryId: string; retryEmailWake?: true }>
    | Readonly<{ kind: "endpointUnavailable" | "accountEncryptionChanged" | "targetUnavailable" | "quotaExceeded" | "alwaysOnRequired" }>
> {
    const { stored, sep3415Control } = params;
    const duplicateSelect = {
        id: true,
        ...(params.verifierKind === PLUGIN_WEBHOOK_UNPROVEN_SENDER_VERIFIER_KIND_V1
            ? { state: true, emailSenderVerifiedForWake: true }
            : {}),
    } as const;
    function projectDuplicate(row: { id: string; state?: string; emailSenderVerifiedForWake?: boolean }) {
        return {
            kind: "duplicate" as const,
            deliveryId: row.id,
            ...(row.state === "queued" && row.emailSenderVerifiedForWake === false ? { retryEmailWake: true as const } : {}),
        };
    }
    if (
        stored && (
            !Number.isSafeInteger(stored.payloadBytes)
            || stored.payloadBytes <= 0
            || stored.payloadBytes > PLUGIN_WEBHOOK_MAX_STORED_ENVELOPE_BYTES_V1
        )
    ) {
        throw new TypeError("Plugin webhook delivery payload must have bounded canonical stored-envelope bytes");
    }
    const now = params.now ?? new Date();
    const transactionDeadlineAtMs =
        resolveWebhookDeliveryTransactionDeadlineAtMsV1(
            params.deadlineAtMs,
        );
    const serverIdentityId = stored ? await getOrCreateServerIdentityId(process.env) : undefined;
    // Endpoint and credential authority precede both the delivery and duplicate confirmation.
    const transactionOptions = { isolationLevel: "Serializable" as const, deadlineAtMs: transactionDeadlineAtMs, signal: params.signal };
    try {
        return await inTx(async (tx) => {
            const endpoint = await tx.pluginWebhookEndpoint.findFirst({
                where: {
                    id: params.endpointId,
                    routeId: params.routeId,
                    revision: params.expectedEndpointRevision,
                    enabled: true,
                    revokedAt: null,
                    releasedAt: null,
                    accountId: { not: null },
                    route: {
                        enabled: true,
                        revokedAt: null,
                        verifierKind: params.verifierKind,
                    },
                },
                select: {
                    id: true,
                    accountId: true,
                    pluginId: true,
                    routeId: true,
                    revision: true,
                    targetMachineId: true,
                    targetMachineInstallationId: true,
                    targetMaterializationId: true,
                    targetPluginVersion: true,
                    webhookContributionId: true,
                    handlerActionId: true,
                    sourceInstanceId: true,
                    providerInstallationId: true,
                    providerConfirmedAt: true,
                    providerRepositoryHookId: true,
                    setupKind: true,
                    telegramStatusNoticeBinding: true,
                    route: {
                        select: {
                            privateBrokerCredential: true,
                            currentCredential: { select: { credentialVersionId: true } },
                            previousCredential: {
                                select: {
                                    credentialVersionId: true,
                                    state: true,
                                    acceptUntil: true,
                                },
                            },
                        },
                    },
                },
            });
            const hostedRepository = endpoint?.setupKind === HOSTED_REPOSITORY_WEBHOOK_SETUP_KIND;
            if (
                !endpoint
                || endpoint.accountId === null
                || endpoint.pluginId === null
                || (stored && !hostedRepository && (
                    endpoint.targetMachineId === null
                    || endpoint.targetMachineInstallationId === null
                    || endpoint.targetMaterializationId === null
                ))
                || (stored && !hostedRepository && endpoint.targetPluginVersion === null)
                || endpoint.webhookContributionId === null
                || endpoint.handlerActionId === null
                || endpoint.sourceInstanceId === null
            ) {
                return { kind: "endpointUnavailable" };
            }
            // Verification streams the request before this transaction. Recheck
            // the exact credential membership at durable admission so retiring
            // a credential cannot race an already verified request into custody.
            const credential = resolveVerifiedWebhookCredential({ ...params, endpoint: { ...endpoint, accountId: endpoint.accountId }, now });
            if (!credential || (params.verifierKind === "github_hmac_sha256_v1" && endpoint.providerRepositoryHookId !== null
                && endpoint.providerRepositoryHookId !== params.githubHookId)) {
                return { kind: "endpointUnavailable" };
            }

            const duplicate = await tx.pluginWebhookDelivery.findUnique({
                where: { deliveryIdentityDigest: params.deliveryIdentityDigest },
                select: duplicateSelect,
            });
            if (duplicate) {
                if (stored && await confirmPluginWebhookEndpointForAuthenticatedDeliveryInTx(tx, {
                    endpointId: endpoint.id,
                    providerConfirmedAt: endpoint.providerConfirmedAt,
                    providerRepositoryHookId: endpoint.providerRepositoryHookId,
                    githubHookId: params.githubHookId,
                    accountId: endpoint.accountId,
                    credentialIsCurrent: credential.current,
                    now,
                })) {
                    await markPluginWebhookAccountChangedInTxV1(tx, { accountId: endpoint.accountId, pluginId: endpoint.pluginId });
                }
                return projectDuplicate(duplicate);
            }

        const deliveryIdentity = {
            endpointId: endpoint.id,
            accountId: endpoint.accountId,
            routeId: endpoint.routeId,
            deliveryIdentityDigest: params.deliveryIdentityDigest,
            verifierKind: params.verifierKind,
            targetPluginId: endpoint.pluginId,
            endpointRevision: endpoint.revision + (params.pairedPolicy ? 1 : 0),
            endpointWebhookContributionId: endpoint.webhookContributionId,
            endpointHandlerActionId: endpoint.handlerActionId,
            endpointSourceInstanceId: endpoint.sourceInstanceId,
            wireVersion: 1,
            payloadVersion: 1,
            nextAttemptAt: now,
            receivedAt: now,
        };
        if (sep3415Control || hostedRepository) {
            const accountTerminalRows = await tx.pluginWebhookDelivery.count({
                where: {
                    accountId: endpoint.accountId, state: { in: ["succeeded", "dead_letter", "discarded"] }, payloadBytes: 0n,
                },
            });
            if (accountTerminalRows >= PLUGIN_WEBHOOK_ACCOUNT_TERMINAL_ROWS_V1) {
                const compacted = await compactExpiredTerminalWebhookRowsInTx(tx, endpoint.accountId, now);
                if (compacted > 0) {
                    await markPluginWebhookAccountChangedInTxV1(tx, { accountId: endpoint.accountId, pluginId: endpoint.pluginId });
                }
                if (accountTerminalRows - compacted >= PLUGIN_WEBHOOK_ACCOUNT_TERMINAL_ROWS_V1) return { kind: "quotaExceeded" };
            }
            const receipt = await tx.pluginWebhookDelivery.create({
                data: {
                    ...deliveryIdentity,
                    // Home-only webhook consumers have no Machine target version.
                    targetPluginVersion: endpoint.targetPluginVersion ?? "",
                    payloadKind: "plain",
                    state: "succeeded",
                    terminalDisposition: "accepted",
                    succeededAt: now,
                    metadataDeleteAt: new Date(now.getTime() + PLUGIN_WEBHOOK_SUCCESS_METADATA_RETENTION_MS_V1),
                },
                select: { id: true },
            });
            if (sep3415Control && await writeSep3415WebhookControlTx(tx, { endpointId: endpoint.id, ...sep3415Control })) {
                await publishAutomationSourceStatusChangeTx(tx, endpoint.accountId);
            }
            if (hostedRepository && await confirmPluginWebhookEndpointForAuthenticatedDeliveryInTx(tx, {
                endpointId: endpoint.id, providerConfirmedAt: endpoint.providerConfirmedAt,
                providerRepositoryHookId: endpoint.providerRepositoryHookId, githubHookId: params.githubHookId,
                accountId: endpoint.accountId, credentialIsCurrent: credential.current, now,
            })) {
                await markPluginWebhookAccountChangedInTxV1(tx, { accountId: endpoint.accountId, pluginId: endpoint.pluginId });
            }
            return { kind: "admitted", deliveryId: receipt.id };
        }

        const { envelope, payloadBytes } = stored;
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, endpoint.accountId, "content");
        if (fence.status !== "ready"
            || !storedEnvelopeTargetsRecipient(stored, await readAccountSealRecipientInTx(tx, endpoint.accountId, { untilComputersReady: true }))) {
            return { kind: "accountEncryptionChanged" };
        }

        const targetMachineId = endpoint.targetMachineId!;
        const target = await resolveCurrentClaimablePluginMachineMaterializationTx({
            tx, accountId: endpoint.accountId, serverIdentityId: serverIdentityId!, machineId: targetMachineId,
            machineInstallationId: endpoint.targetMachineInstallationId!, materializationId: endpoint.targetMaterializationId!,
            pluginId: endpoint.pluginId, version: endpoint.targetPluginVersion!, requiredMachineOperationCapability: "pluginWebhookClaim",
        });
        if (target.kind !== "current") return { kind: "targetUnavailable" };

        const { sql, raw } = prismaRuntime;
        const mysql = getDbProviderFromEnv(process.env, "postgres") === "mysql";
        const column = (name: string) => raw(mysql ? `\`${name}\`` : `"${name}"`);
        const table = column("PluginWebhookDelivery");
        const bytes = column("payloadBytes");
        const payload = sql`${bytes} > 0 AND state IN ('queued', 'claimed', 'dead_letter')`;
        const terminal = sql`${bytes} = 0 AND state IN ('succeeded', 'dead_letter', 'discarded')`;
        const [quota] = await tx.$queryRaw<Array<{
            endpoint_rows: bigint | number;
            account_rows: bigint | number;
            endpoint_bytes: unknown;
            account_bytes: unknown;
            terminal_rows: bigint | number;
        }>>(sql`
            SELECT endpoint_rows, account_rows, endpoint_bytes, account_bytes, terminal_rows
            FROM (
                SELECT COUNT(*) AS endpoint_rows, COALESCE(SUM(${bytes}), 0) AS endpoint_bytes
                FROM ${table}
                WHERE ${column("endpointId")} = ${endpoint.id} AND ${payload}
            ) AS endpoint_quota
            CROSS JOIN (
                SELECT COUNT(*) AS account_rows, COALESCE(SUM(${bytes}), 0) AS account_bytes
                FROM ${table}
                WHERE ${column("accountId")} = ${endpoint.accountId} AND ${payload}
            ) AS account_quota
            CROSS JOIN (
                SELECT COUNT(*) AS terminal_rows
                FROM ${table}
                WHERE ${column("accountId")} = ${endpoint.accountId} AND ${terminal}
            ) AS terminal_quota
        `);
        let accountTerminalRows = Number(quota.terminal_rows);

        let compactedTerminalRows = 0;
        if (accountTerminalRows >= PLUGIN_WEBHOOK_ACCOUNT_TERMINAL_ROWS_V1) {
            compactedTerminalRows = await compactExpiredTerminalWebhookRowsInTx(tx, endpoint.accountId, now);
            // This Serializable snapshot counted the exact terminal set;
            // deleting its known subset cannot require another census.
            accountTerminalRows -= compactedTerminalRows;
        }

        const quotaRejection = resolvePluginWebhookDeliveryQuotaRejectionV1({
            endpointPayloadRows: Number(quota.endpoint_rows),
            accountPayloadRows: Number(quota.account_rows),
            endpointPayloadBytes: BigInt(String(quota.endpoint_bytes)),
            accountPayloadBytes: BigInt(String(quota.account_bytes)),
            accountTerminalRows,
            candidatePayloadBytes: BigInt(payloadBytes),
        });
        if (quotaRejection) {
            if (compactedTerminalRows > 0) {
                await markPluginWebhookAccountChangedInTxV1(tx, {
                    accountId: endpoint.accountId,
                    pluginId: endpoint.pluginId,
                });
            }
            return { kind: "quotaExceeded" };
        }
        const planDeliveryAdmission = await admitWebhookDeliveryInTx(tx, endpoint.accountId,
            await readHomeEffectiveEnv({ tx }), now, isHostedSharedAppWebhookSetupV1(endpoint.setupKind));
        if (!planDeliveryAdmission.ok) {
            if (planDeliveryAdmission.error === "always_on_required") return { kind: "alwaysOnRequired" };
            return { kind: planDeliveryAdmission.error === "hosted_ingress_events_limit" ? "quotaExceeded" : "targetUnavailable" };
        }

        if (params.pairedPolicy) {
            const paired = await tx.pluginWebhookEndpoint.updateMany({
                where: { id: endpoint.id, revision: endpoint.revision },
                data: { routingPolicy: params.pairedPolicy, revision: { increment: 1 } },
            });
            if (paired.count !== 1) return { kind: "endpointUnavailable" };
        }
        const created = await tx.pluginWebhookDelivery.create({
            data: {
                ...deliveryIdentity,
                targetMachineId,
                targetMachineInstallationId: endpoint.targetMachineInstallationId,
                targetMaterializationId: endpoint.targetMaterializationId,
                targetPluginVersion: endpoint.targetPluginVersion!,
                // Persist the plaintext or ciphertext classification. The payload retains its envelope suite.
                payloadKind: envelope.t === "plain" ? "plain" : "encrypted",
                payload: envelope,
                payloadBytes: BigInt(payloadBytes),
                state: "queued",
                attemptCount: 0,
                replayCount: 0,
                revision: 0,
                metadataDeleteAt: new Date(now.getTime() + PLUGIN_WEBHOOK_MAX_QUEUED_AGE_MS_V1),
            },
            select: { id: true },
        });
        if (params.sep3415ReplayCursor !== undefined) {
            await writeSep3415ReplayCursorTx(tx, endpoint.id, params.sep3415ReplayCursor);
        }
        // Confirmation follows durable custody of a delivery authenticated by
        // the capability URL or current credential. Refused deliveries and
        // deliveries signed with a superseded secret leave it unchanged.
        await confirmPluginWebhookEndpointForAuthenticatedDeliveryInTx(tx, {
            endpointId: endpoint.id,
            providerConfirmedAt: endpoint.providerConfirmedAt,
            providerRepositoryHookId: endpoint.providerRepositoryHookId,
            githubHookId: params.githubHookId,
            accountId: endpoint.accountId,
            credentialIsCurrent: credential.current,
            now,
        });
        const accountId = endpoint.accountId;
        const accountChangeCursor = await markPluginWebhookAccountChangedInTxV1(tx, {
            accountId,
            pluginId: endpoint.pluginId,
        });
        const wake = await publishManagedWebhookDeliveryWakeInTx(tx, {
            accountId, machineId: targetMachineId, deliveryId: created.id, endpointId: endpoint.id,
            verifierKind: params.verifierKind,
        });
        if (params.onCommittedWake) {
            afterTx(tx, () => {
                params.onCommittedWake?.({
                    accountId, targetMachineId, accountChangeCursor: accountChangeCursor.resolveCursor(),
                });
            });
        }
        const binding = isManagedPowerAsleepV1(wake?.power) && endpoint.telegramStatusNoticeBinding
            ? PluginWebhookTelegramStatusNoticeBindingV1Schema.safeParse(endpoint.telegramStatusNoticeBinding) : null;
        return { kind: "admitted", deliveryId: created.id, ...(binding?.success ? { hostedStatusNotice: {
            accountId, pluginId: endpoint.pluginId, deliveryId: created.id, bindingId: endpoint.id,
            binding: binding.data,
        } } : {}) };
        }, transactionOptions);
    } catch (error) {
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        const duplicate = await inTx(async (tx) => {
            const endpoint = await tx.pluginWebhookEndpoint.findFirst({
                where: {
                    id: params.endpointId,
                    routeId: params.routeId,
                    revision: params.expectedEndpointRevision,
                    enabled: true,
                    revokedAt: null,
                    releasedAt: null,
                    route: { enabled: true, revokedAt: null, verifierKind: params.verifierKind },
                },
                select: {
                    id: true,
                    accountId: true,
                    pluginId: true,
                    revision: true,
                    setupKind: true,
                    providerConfirmedAt: true,
                    providerRepositoryHookId: true,
                    route: {
                        select: {
                            privateBrokerCredential: true,
                            currentCredential: { select: { credentialVersionId: true } },
                            previousCredential: {
                                select: { credentialVersionId: true, state: true, acceptUntil: true },
                            },
                        },
                    },
                },
            });
            if (!endpoint || endpoint.accountId === null || endpoint.pluginId === null || (params.verifierKind === "github_hmac_sha256_v1" && endpoint.providerRepositoryHookId !== null
                && endpoint.providerRepositoryHookId !== params.githubHookId)) return null;
            const credential = resolveVerifiedWebhookCredential({ ...params, endpoint: { ...endpoint, accountId: endpoint.accountId }, now });
            if (!credential) return null;
            const row = await tx.pluginWebhookDelivery.findUnique({
                where: { deliveryIdentityDigest: params.deliveryIdentityDigest },
                select: duplicateSelect,
            });
            if (!row) return null;
            if (stored && await confirmPluginWebhookEndpointForAuthenticatedDeliveryInTx(tx, {
                endpointId: endpoint.id,
                providerConfirmedAt: endpoint.providerConfirmedAt,
                providerRepositoryHookId: endpoint.providerRepositoryHookId,
                githubHookId: params.githubHookId,
                accountId: endpoint.accountId,
                credentialIsCurrent: credential.current,
                now,
            })) {
                await markPluginWebhookAccountChangedInTxV1(tx, { accountId: endpoint.accountId, pluginId: endpoint.pluginId });
            }
            return row;
        }, transactionOptions);
        if (!duplicate) throw error;
        return projectDuplicate(duplicate);
    }
}
