import { StoredPrivateWebhookBindingV1Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { AutomationRunResultStoredV1Schema } from '@happier-dev/protocol/automations/automationEventV1';
import { isAutomationTriggerEvidenceCiphertextV1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { PluginWebhookAccountSafeStatusResultV1Schema, PluginWebhookAccountStatusResultV1Schema, type PluginWebhookAccountSafeStatusResultV1, PluginWebhookAutomationAdmissionUnresolvedV1Schema, type PluginWebhookAccountStatusRequestV1, type PluginWebhookAccountStatusResultV1, type PluginWebhookDeliveryWakeReadResultV1 } from '@happier-dev/protocol/plugins/webhooks/statusV1';

import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { validateAutomationStoredContentEnvelopeOuterForMode } from "@/app/automations/automationStoredContentRead";
import { readManagedWebhookDeliveryWakeInTx } from "@/app/machines/managed/managedWake";
import { resolveCurrentClaimablePluginMachineMaterializationsTx } from "@/app/plugins/availability/claimableMaterializations";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";
import { readHomeConfigEnv } from "@/app/home/settings/homeSettings";
import { inReadSnapshot } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { decodeStoredText } from "@/storage/storedContent";

import { ageOverduePluginWebhookDeliveriesV1, recoverExpiredPluginWebhookClaimsV1 } from "./claimStore";
import { projectPluginWebhookEndpointReadinessV1 } from "./endpointReadiness";
import { formatPluginWebhookEndpointPublicUrlV1 } from "./endpointStore";
import { projectBrokerWebhookVerifier } from "./privateWebhookCredential";
import { usesProviderWebhookSigningSecretV1 } from "./verifiers/catalog";
import { readHostedTelegramNoticeReceipt } from "./hostedTelegramStatusNotice";
import { validatePluginWebhookStoredEnvelopeForAccountCurrentnessV1 } from "./storedEnvelope";

export async function readPluginWebhookDeliveryWakeV1(input: Readonly<{
    accountId: string;
    deliveryId: string;
    connectionWake?: boolean;
    rentalWakeHold?: boolean;
}>): Promise<PluginWebhookDeliveryWakeReadResultV1 | null> {
    return await inReadSnapshot(async (tx) => {
        const row = await tx.pluginWebhookDelivery.findFirst({
            where: { id: input.deliveryId, accountId: input.accountId },
            select: {
                endpointId: true, verifierKind: true, emailSenderVerifiedForWake: true,
                targetMachineId: true, state: true, payload: true, receivedAt: true,
                statusNoticeSentAt: true, statusNoticeOutcome: true, automationRunId: true, repliedAt: true,
                account: { select: { encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true } },
            },
        });
        if (!row) return null;
        const wake = row.targetMachineId ? await readManagedWebhookDeliveryWakeInTx(tx, {
            ...input, machineId: row.targetMachineId, endpointId: row.endpointId,
            verifierKind: row.verifierKind, emailSenderVerifiedForWake: row.emailSenderVerifiedForWake,
        }) : null;
        const notice = readHostedTelegramNoticeReceipt(row.statusNoticeOutcome);
        const woke = Boolean(notice || (row.state === 'queued' && wake?.eligibleForWake));
        const rentalWakeOwnerAccountId = input.rentalWakeHold && row.state === 'queued'
            ? wake?.rentalWakeOwnerAccountId : undefined;
        if (input.connectionWake && ((!woke && !rentalWakeOwnerAccountId) || (row.repliedAt && Date.now() - row.repliedAt.getTime() >= 24 * 60 * 60 * 1000))) {
            return null;
        }
        const currentness = deriveAccountEncryptionCurrentnessFromRow(row.account);
        const incoming = currentness.status === "inconsistent" ? null
            : validatePluginWebhookStoredEnvelopeForAccountCurrentnessV1({ currentness: currentness.currentness, envelope: row.payload });
        const run = row.automationRunId ? await tx.automationRun.findFirst({
            where: { accountId: input.accountId, id: row.automationRunId },
            select: {
                id: true, startedAt: true, resultEnvelope: true, resultEnvelopeBytes: true,
                ...(!incoming?.ok || input.connectionWake ? { triggerEvidenceEnvelope: true } : {}),
            },
        }) : null;
        const mode = currentness.status === "inconsistent" ? null : currentness.currentness.encryptionMode;
        const conversation = mode && run?.triggerEvidenceEnvelope
            ? validateAutomationStoredContentEnvelopeOuterForMode({ raw: run.triggerEvidenceEnvelope, mode }) : null;
        const incomingConversation = conversation?.kind === "available"
            && (conversation.envelope.t === "plain" || isAutomationTriggerEvidenceCiphertextV1(conversation.envelope.c))
            ? conversation.envelope : null;
        const stages: PluginWebhookDeliveryWakeReadResultV1['stages'] = ['received'];
        if (row.statusNoticeSentAt) stages.push('statusNoteSent');
        if (woke) stages.push('wakingMachine');
        if (run?.startedAt) stages.push('agentWorking');
        if (row.repliedAt) stages.push('replied');
        const noticeText = notice
            ? (await import('@happier-dev/plugins-channel-telegram/hosted')).describeTelegramHostedStatusNotice(notice.status) : null;
        return {
            deliveryId: input.deliveryId,
            stages,
            machine: { machineId: row.targetMachineId, managedId: wake?.managedId ?? null, power: wake?.power ?? null,
                ...(rentalWakeOwnerAccountId ? { rentalWakeOwnerAccountId } : {}) },
            incoming: incoming?.ok ? incoming.envelope : null,
            incomingConversation,
            statusNotice: notice && noticeText !== null ? {
                outcome: notice.outcome,
                sentAt: notice.outcome === 'delivered' ? row.statusNoticeSentAt?.getTime() ?? null : null,
                text: noticeText,
            } : null,
            automationRunId: run?.id ?? null,
            repliedAt: row.repliedAt?.getTime() ?? null,
            reply: row.repliedAt && run && mode ? projectWakeReplyEnvelope(run, mode) : null,
            ...(input.connectionWake ? { connectionWake: {
                receivedAt: row.receivedAt.getTime(),
                agentStartedAt: run?.startedAt?.getTime() ?? null,
                wakeFailed: notice?.status.notice === 'wakeFailed',
                endToEndEncrypted: row.account.encryptionMode !== 'plain',
            } } : {}),
        };
    });
}

function projectWakeReplyEnvelope(run: Readonly<{
    resultEnvelope: string | null;
    resultEnvelopeBytes: Uint8Array | null;
}>, mode: 'plain' | 'e2ee'): PluginWebhookDeliveryWakeReadResultV1['reply'] {
    try {
        const serialized = decodeStoredText(run.resultEnvelope, run.resultEnvelopeBytes);
        const parsed = AutomationRunResultStoredV1Schema.safeParse(serialized && JSON.parse(serialized));
        return parsed.success && parsed.data.t === (mode === 'e2ee' ? 'encrypted' : 'plain') ? parsed.data : null;
    } catch {
        return null;
    }
}

type AccountStatusRead = Readonly<{
    accountId: string;
    input: PluginWebhookAccountStatusRequestV1;
    now?: Date;
    wakeSourceInstanceId?: string;
}>;

export function readPluginWebhookAccountStatusV1(
    params: AccountStatusRead & Readonly<{ projection: "safe" }>,
): Promise<PluginWebhookAccountSafeStatusResultV1>;
export function readPluginWebhookAccountStatusV1(
    params: AccountStatusRead & Readonly<{ projection?: "present_user" }>,
): Promise<PluginWebhookAccountStatusResultV1>;
export async function readPluginWebhookAccountStatusV1(
    params: AccountStatusRead & Readonly<{ projection?: "safe" | "present_user" }>,
): Promise<PluginWebhookAccountSafeStatusResultV1> {
    const input = params.input;
    const wakeSource = params.projection === "present_user" ? params.wakeSourceInstanceId : undefined;
    const now = params.now ?? new Date();
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);
    let publicBaseUrl: string | null = null;
    if (params.projection !== "safe") {
        publicBaseUrl = resolveConfiguredPublicServerUrl(await readHomeConfigEnv()) ?? null;
        if (!publicBaseUrl) throw new Error("Plugin webhook public URL is unavailable");
    }
    // Deadlines are decided at read time: this Account's lapsed leases get the one
    // lapsed-lease transition and its past-deadline queued work is dead-lettered before
    // anything is counted, so no background pass has to run first.
    const batchSize = 500;
    for (;;) {
        const recovered = await recoverExpiredPluginWebhookClaimsV1({ accountId: params.accountId, batchSize, now });
        if (recovered.requeued + recovered.deadLettered < batchSize) break;
    }
    for (;;) {
        const aged = await ageOverduePluginWebhookDeliveriesV1({ accountId: params.accountId, batchSize, now });
        if (aged.deadLettered < batchSize) break;
    }
    return await inReadSnapshot(async (tx) => {
        const rows = await tx.pluginWebhookEndpoint.findMany({
            where: {
                accountId: params.accountId,
                ...(wakeSource === undefined ? {} : { sourceInstanceId: wakeSource, enabled: true, revokedAt: null, releasedAt: null,
                    route: { enabled: true, revokedAt: null } }),
                ...(input.endpointCursor ? { id: { gt: input.endpointCursor } } : {}),
            },
            orderBy: { id: "asc" },
            take: input.pageSize + 1,
            select: {
                id: true,
                revision: true,
                pluginId: true,
                webhookContributionId: true,
                sourceInstanceId: true,
                routingKind: true,
                providerInstallationId: true,
                enabled: true,
                revokedAt: true,
                releasedAt: true,
                providerRepositoryHookId: true,
                brokerEventPermissions: true,
                providerConfirmedAt: true,
                handlerActionId: true,
                createdAt: true,
                targetMachineId: true,
                targetMachineInstallationId: true,
                targetMaterializationId: true,
                targetPluginVersion: true,
                route: {
                    select: {
                        id: true,
                        opaqueRouteId: publicBaseUrl !== null,
                        enabled: true,
                        revokedAt: true,
                        verifierKind: true,
                        privateBrokerCredential: true,
                        previousCredential: {
                            select: { credentialVersionId: true, acceptUntil: true },
                        },
                    },
                },
            },
        });
        const page = rows.slice(0, input.pageSize);
        const endpointIds = page.map((row) => row.id);
        const readCountsChunk = (idChunk: readonly string[]) => tx.pluginWebhookDelivery.groupBy({
            by: ["endpointId", "state", "attemptCount"],
            where: { accountId: params.accountId, endpointId: { in: [...idChunk] } },
            _count: { _all: true },
            _min: { receivedAt: true, lastErrorCode: true },
        });
        const readTransferCountsChunk = (idChunk: readonly string[]) => tx.pluginWebhookDelivery.groupBy({
            by: [
                "endpointId",
                "targetMachineId",
                "targetMachineInstallationId",
                "targetMaterializationId",
                "targetPluginId",
                "targetPluginVersion",
            ],
            where: {
                accountId: params.accountId,
                endpointId: { in: [...idChunk] },
                state: { in: ["queued", "dead_letter"] },
                payloadBytes: { gt: 0n },
            },
            _count: { _all: true },
        });
        const counts: Awaited<ReturnType<typeof readCountsChunk>> = [];
        const transferCounts: Awaited<ReturnType<typeof readTransferCountsChunk>> = [];
        for (const idChunk of portableQueryChunks({ values: endpointIds, bindingsPerValue: 1, fixedBindings: 6 })) {
            counts.push(...await readCountsChunk(idChunk));
            transferCounts.push(...await readTransferCountsChunk(idChunk));
        }
        const configuredEndpoints = page.flatMap((row) => {
            if (
                row.pluginId === null
                || row.webhookContributionId === null
                || row.sourceInstanceId === null
                || row.targetMachineId === null
                || row.targetMachineInstallationId === null
                || row.targetMaterializationId === null
                || row.targetPluginVersion === null
                || (row.routingKind !== "accountEndpoint" && row.routingKind !== "providerInstallation")
            ) return [];
            return [{
                ...row,
                pluginId: row.pluginId,
                webhookContributionId: row.webhookContributionId,
                sourceInstanceId: row.sourceInstanceId,
                routingKind: row.routingKind,
                target: {
                    machineId: row.targetMachineId,
                    machineInstallationId: row.targetMachineInstallationId,
                    materializationId: row.targetMaterializationId,
                    pluginId: row.pluginId,
                    version: row.targetPluginVersion,
                },
            } as const];
        });
        const current = await resolveCurrentClaimablePluginMachineMaterializationsTx({
            tx,
            accountId: params.accountId,
            serverIdentityId,
            requiredMachineOperationCapability: "pluginWebhookClaim",
            targets: configuredEndpoints.map(({ target }) => target),
        });
        const targetKey = ({ machineId, machineInstallationId, materializationId, pluginId, version }:
            (typeof configuredEndpoints)[number]["target"]) =>
            JSON.stringify([machineId, machineInstallationId, materializationId, pluginId, version]);
        const currentKeys = new Set(current.map(targetKey));
        const countsByEndpointId = new Map<string, Array<(typeof counts)[number]>>();
        for (const item of counts) {
            const bucket = countsByEndpointId.get(item.endpointId);
            if (bucket) bucket.push(item);
            else countsByEndpointId.set(item.endpointId, [item]);
        }
        const transferCountsByEndpointId = new Map<string, Array<(typeof transferCounts)[number]>>();
        for (const item of transferCounts) {
            const bucket = transferCountsByEndpointId.get(item.endpointId);
            if (bucket) bucket.push(item);
            else transferCountsByEndpointId.set(item.endpointId, [item]);
        }
        const latest = wakeSource === undefined || configuredEndpoints.length === 0 ? null
            : await tx.pluginWebhookDelivery.findFirst({
                where: { accountId: params.accountId, endpointId: { in: configuredEndpoints.map(row => row.id) } },
                orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
                select: { id: true, endpointId: true },
            });
        const endpoints: Array<PluginWebhookAccountStatusResultV1["endpoints"][number] | PluginWebhookAccountSafeStatusResultV1["endpoints"][number]> = [];
        for (const row of configuredEndpoints) {
            const targetStatus = currentKeys.has(targetKey(row.target)) ? "current" : "unavailable";
            const endpointCounts = countsByEndpointId.get(row.id) ?? [];
            let oldest: number | null = null;
            let queued = 0;
            let retrying = 0;
            let retryErrorCode: string | null = null;
            let claimed = 0;
            let deadLetter = 0;
            for (const item of endpointCounts) {
                const n = item._count._all;
                if (item.state === "queued") {
                    if (item.attemptCount === 0) queued += n;
                    else if (item.attemptCount > 0) {
                        retrying += n;
                        const code = item._min.lastErrorCode;
                        if (code !== null && (retryErrorCode === null || code < retryErrorCode)) retryErrorCode = code;
                    }
                    const minMs = item._min.receivedAt?.getTime() ?? null;
                    if (minMs !== null && (oldest === null || minMs < oldest)) oldest = minMs;
                } else if (item.state === "claimed") {
                    claimed += n;
                    const minMs = item._min.receivedAt?.getTime() ?? null;
                    if (minMs !== null && (oldest === null || minMs < oldest)) oldest = minMs;
                } else if (item.state === "dead_letter") {
                    deadLetter += n;
                }
            }
            // Every movable row frozen away from where this endpoint now
            // delivers, aggregated across however many times the target moved.
            // `delivery.movePending` moves all of them, so counting only the
            // immediately prior target would under-report the offered work.
            let eligibleTransferCount = 0;
            const endpointTransfers = transferCountsByEndpointId.get(row.id);
            if (endpointTransfers) {
                for (const item of endpointTransfers) {
                    if (!(
                        item.targetMachineId === row.targetMachineId
                        && item.targetMachineInstallationId === row.targetMachineInstallationId
                        && item.targetMaterializationId === row.targetMaterializationId
                        && item.targetPluginId === row.pluginId
                        && item.targetPluginVersion === row.targetPluginVersion
                    )) {
                        eligibleTransferCount += item._count._all;
                    }
                }
            }
            const privateBinding = StoredPrivateWebhookBindingV1Schema.safeParse(row.route.privateBrokerCredential);
            const canEnroll = row.enabled && !row.revokedAt && !row.releasedAt && row.route.enabled && !row.route.revokedAt
                && row.routingKind === 'accountEndpoint' && row.route.verifierKind === 'github_hmac_sha256_v1';
            const installed = privateBinding.data;
            const ordinaryPrivate = installed?.active && 'endpoint' in installed.reference ? installed.reference : null;
            const legacyPrivate = installed?.active && 'resourceRevision' in installed.reference ? installed.reference : null;
            const brokerVerifier = input.includeBrokerVerifier
                ? projectBrokerWebhookVerifier(row.route, row.providerRepositoryHookId,
                    row.routingKind === 'providerInstallation' ? { installationId: row.providerInstallationId,
                        brokerEventPermissions: row.brokerEventPermissions } : undefined)
                : undefined;
            const privateCredential = ordinaryPrivate || row.routingKind !== 'accountEndpoint' ? undefined : legacyPrivate
                ? { status: 'enrolled' as const, resourceRevision: legacyPrivate.resourceRevision }
                : canEnroll && (privateBinding.success || row.route.privateBrokerCredential === null)
                    ? { status: 'available' as const, ...(privateBinding.success ? { reEnrollment: true as const } : {}) }
                    : row.route.privateBrokerCredential !== null ? { status: 'withdrawn' as const } : undefined;
            endpoints.push({
                ...(privateCredential ? { privateCredential } : {}),
                ...(brokerVerifier ? { brokerVerifier: brokerVerifier.current ? 'enrolled' as const : 'available' as const } : {}),
                webhookEndpointId: row.id,
                revision: row.revision,
                contribution: { pluginId: row.pluginId, localId: row.webhookContributionId },
                targetMaterialization: {
                    machineId: row.target.machineId,
                    materializationId: row.target.materializationId,
                    pluginId: row.pluginId,
                },
                sourceInstanceId: row.sourceInstanceId,
                routing: row.routingKind,
                ...(row.routingKind === 'accountEndpoint' && usesProviderWebhookSigningSecretV1(row.route.verifierKind)
                    ? { providerSigningSecretRequired: true as const }
                    : {}),
                readiness: projectPluginWebhookEndpointReadinessV1({
                    endpointEnabled: row.enabled,
                    endpointRevokedAt: row.revokedAt,
                    routeEnabled: row.route.enabled,
                    routeRevokedAt: row.route.revokedAt,
                    targetStatus,
                    providerConfirmedAt: row.providerConfirmedAt,
                    oneTimeCredentialDisclosureLost: false,
                    handlerActionId: row.handlerActionId,
                }),
                targetStatus,
                ...(publicBaseUrl ? {
                    publicUrl: formatPluginWebhookEndpointPublicUrlV1(publicBaseUrl, row.route.opaqueRouteId),
                    ...(latest?.endpointId === row.id ? { latestDeliveryId: latest.id } : {}),
                } : {}),
                createdAt: row.createdAt.getTime(),
                ...(row.revokedAt ? { revokedAt: row.revokedAt.getTime() } : {}),
                queue: {
                    queued,
                    retrying,
                    ...(retryErrorCode === null ? {} : { retryErrorCode }),
                    claimed,
                    deadLetter,
                    oldestPendingAtMs: oldest,
                },
                ...(eligibleTransferCount > 0 ? {
                    pendingTargetTransfer: { eligibleDeliveryCount: eligibleTransferCount },
                } : {}),
                // `acceptUntil` is authoritative at verification; a lapsed previous credential is
                // shown as gone even before the hourly retention pass retires its row.
                ...(row.routingKind === "accountEndpoint" && row.route.previousCredential?.acceptUntil
                    && row.route.previousCredential.acceptUntil.getTime() > now.getTime() ? {
                    credentialRotation: {
                        previousCredentialVersionId: row.route.previousCredential.credentialVersionId,
                        previousAcceptUntilMs: row.route.previousCredential.acceptUntil.getTime(),
                    },
                } : {}),
            });
        }
        const deadLetters = input.deadLetterPageSize === 0 ? [] : await tx.pluginWebhookDelivery.findMany({
            where: { accountId: params.accountId, state: "dead_letter", deadLetteredAt: { not: null },
                targetMachineId: { not: null }, targetMaterializationId: { not: null } },
            orderBy: [{ deadLetteredAt: "desc" }, { id: "asc" }],
            take: input.deadLetterPageSize,
            select: {
                id: true,
                endpointId: true,
                revision: true,
                deliveryIdentityDigest: true,
                lastErrorCode: true,
                automationAdmissionUnresolved: true,
                attemptCount: true,
                replayCount: true,
                receivedAt: true,
                deadLetteredAt: true,
                targetMachineId: true,
                targetMaterializationId: true,
                targetPluginId: true,
            },
        });
        const resultSchema = publicBaseUrl
            ? PluginWebhookAccountStatusResultV1Schema : PluginWebhookAccountSafeStatusResultV1Schema;
        return resultSchema.parse({
            endpoints,
            nextEndpointCursor: rows.length > input.pageSize ? page.at(-1)?.id ?? null : null,
            deadLetters: deadLetters.flatMap((row) => row.deadLetteredAt && row.targetMachineId && row.targetMaterializationId ? [{
                deliveryId: row.id,
                webhookEndpointId: row.endpointId,
                revision: row.revision,
                deliveryIdentityDigestPrefix: row.deliveryIdentityDigest.slice(0, 12),
                errorCode: row.lastErrorCode,
                attemptCount: row.attemptCount,
                replayCount: row.replayCount,
                receivedAtMs: row.receivedAt.getTime(),
                deadLetteredAtMs: row.deadLetteredAt.getTime(),
                targetMaterialization: {
                    machineId: row.targetMachineId,
                    materializationId: row.targetMaterializationId,
                    pluginId: row.targetPluginId,
                },
                automationAdmissionUnresolved: row.automationAdmissionUnresolved === null
                    ? null
                    : PluginWebhookAutomationAdmissionUnresolvedV1Schema.parse(row.automationAdmissionUnresolved),
            }] : []),
        });
    });
}
